import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

const git = vi.hoisted(() => ({
  init: vi.fn().mockResolvedValue(null),
  add: vi.fn().mockResolvedValue(null),
  commit: vi.fn().mockResolvedValue("artifact-commit"),
  push: vi.fn().mockResolvedValue(null),
}));

vi.mock("isomorphic-git", () => git);
vi.mock("isomorphic-git/http/web", () => ({ default: {} }));

vi.mock("cloudflare:workers", () => ({
  WorkflowEntrypoint: class {
    protected env: unknown;

    constructor(_context: unknown, env: unknown) {
      this.env = env;
    }
  },
}));

import type { WorkflowDocument } from "../shared/workflow-document.ts";
import { AI_GATEWAY_AUTO_MODEL } from "../shared/workflow-schema.ts";
import { CONNECTOR_SYSTEM_PROMPT } from "./connector-prompt.ts";
import { SITE_AUTHORING_PROMPT } from "./site-authoring-prompt.ts";
import type { Env } from "./worker.ts";
import { WorkflowRunner, type WorkflowRequest } from "./workflow.ts";

const document: WorkflowDocument = {
  schemaVersion: 1,
  name: "All actions",
  nodes: [
    {
      id: "jira",
      type: "input",
      position: { x: 0, y: 0 },
      data: {
        label: "Jira",
        description: "",
        input: { type: "jira", url: new URL("https://jira.example.com"), jql: "project = TEAM" },
      },
    },
    {
      id: "observability",
      type: "input",
      position: { x: 0, y: 100 },
      data: {
        label: "Observability",
        description: "",
        input: {
          type: "workers-observability",
          url: new URL("https://api.cloudflare.com/client/v4"),
          accountId: "account-id",
          query: "events | limit 10",
        },
      },
    },
    {
      id: "ai",
      type: "connector",
      position: { x: 100, y: 0 },
      data: {
        label: "AI",
        connectorType: "ai-transform",
        model: "@cf/test/model",
        prompt: "Write a report.",
        bindings: [
          { name: "issues", sourceNodeId: "jira", selector: "$.issues" },
          { name: "events", sourceNodeId: "observability", selector: "$.result.events" },
        ],
      },
    },
    {
      id: "text",
      type: "output",
      position: { x: 200, y: 0 },
      data: { label: "Text", description: "", output: { type: "text", format: "markdown" } },
    },
    {
      id: "ai-review",
      type: "connector",
      position: { x: 200, y: 200 },
      data: {
        label: "AI review",
        connectorType: "ai-transform",
        model: AI_GATEWAY_AUTO_MODEL,
        prompt: "Review the report.",
        bindings: [],
      },
    },
    {
      id: "csv",
      type: "output",
      position: { x: 200, y: 50 },
      data: {
        label: "CSV",
        description: "",
        output: { type: "csv", delimiter: ",", includeHeaders: true },
      },
    },
    {
      id: "email",
      type: "output",
      position: { x: 200, y: 100 },
      data: {
        label: "Email",
        description: "",
        output: { type: "emails", recipients: ["team@example.com"], subject: "Report" },
      },
    },
    {
      id: "site",
      type: "output",
      position: { x: 200, y: 150 },
      data: {
        label: "Site",
        description: "",
        output: {
          type: "site",
          projectName: "Weekly Report / 2026",
          files: [{ path: "index.html", content: "<main>Weekly report</main>" }],
          runtime: "sandbox",
          database: "durable-object",
          bindings: [{ name: "report", sourceNodeId: "ai" }],
        },
      },
    },
  ],
  edges: [
    { id: "jira-ai", source: "jira", target: "ai" },
    { id: "observability-ai", source: "observability", target: "ai" },
    { id: "ai-text", source: "ai", target: "text" },
    { id: "ai-csv", source: "ai", target: "csv" },
    { id: "ai-email", source: "ai", target: "email" },
    { id: "ai-site", source: "ai", target: "site" },
    { id: "ai-review", source: "ai", target: "ai-review" },
  ],
};

afterEach(() => vi.restoreAllMocks());

describe("WorkflowRunner", () => {
  it("executes every action declared by the workflow schema", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input : input.url,
      );
      if (url.pathname.endsWith("/workers/observability/telemetry/query")) {
        return Promise.resolve(Response.json({ result: { events: [{ message: "ok" }] } }));
      }
      if (init?.method === undefined) return Promise.resolve(Response.json({}, { status: 404 }));
      if (url.pathname.endsWith("/deployments")) {
        return Promise.resolve(
          Response.json({ success: true, result: { url: "https://deployment.pages.dev" } }),
        );
      }
      return Promise.resolve(Response.json({ success: true, result: {} }));
    });
    const aiRun = vi
      .fn()
      .mockResolvedValue({
        choices: [
          {
            finish_reason: "stop",
            text: "I reviewed the inputs and prepared the report.assistantfinalweekly report",
          },
        ],
      });
    const gatewayRun = vi
      .fn()
      .mockResolvedValue(Response.json({ choices: [{ message: { content: "weekly report" } }] }));
    const send = vi.fn().mockResolvedValue({ messageId: "message-1" });
    const revokeToken = vi.fn().mockResolvedValue(true);
    const artifactsRepo = {
      createToken: vi.fn().mockResolvedValue({ plaintext: "artifact-token?expires=1" }),
      revokeToken,
    };
    const artifacts = { get: vi.fn().mockResolvedValue(artifactsRepo), create: vi.fn() };
    const env = {
      AI: { run: aiRun, gateway: () => ({ run: gatewayRun }) },
      ARTIFACTS: artifacts,
      ARTIFACTS_NAMESPACE: "team-macteam",
      SEND_EMAIL: { send },
      EMAIL_FROM: "reports@example.com",
      CLOUDFLARE_API_TOKEN: "cloudflare-token",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
    } as unknown as Env;
    const stepDo = vi.fn((_name: string, _config: unknown, callback: () => Promise<string>) =>
      callback(),
    );
    const step = { do: stepDo } as unknown as WorkflowStep;
    const source = JSON.stringify(document);
    const event: WorkflowEvent<WorkflowRequest> = {
      payload: { browserSessionId: "browser-id", source },
      timestamp: new Date(),
      instanceId: "instance-id",
      workflowName: "workflow-runner",
    };
    const runner = new WorkflowRunner({} as ExecutionContext, env);

    const result = await runner.run(event, step);

    expect(result).toEqual({
      browserSessionId: "browser-id",
      workflowName: "All actions",
      outputs: {
        text: "weekly report",
        csv: "value\nweekly report",
        email: { delivered: true, messageId: "message-1", recipients: ["team@example.com"] },
        site: {
          projectName: "weekly-report-2026",
          artifact: { repository: "weekly-report-2026", commit: "artifact-commit" },
          deployment: { url: "https://deployment.pages.dev" },
        },
      },
    });
    expect(stepDo).toHaveBeenCalledTimes(8);
    expect(aiRun).toHaveBeenCalledWith(
      "@cf/test/model",
      expect.objectContaining({
        messages: [
          { role: "system", content: CONNECTOR_SYSTEM_PROMPT },
          expect.objectContaining({
            role: "user",
            content: expect.stringContaining(SITE_AUTHORING_PROMPT),
          }),
        ],
        max_tokens: 1_024,
        reasoning_effort: "low",
      }),
    );
    expect(gatewayRun).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "compat",
        query: expect.objectContaining({
          model: AI_GATEWAY_AUTO_MODEL,
          messages: [
            { role: "system", content: CONNECTOR_SYSTEM_PROMPT },
            expect.objectContaining({ content: expect.stringContaining("weekly report") }),
          ],
          max_tokens: 1_024,
          reasoning_effort: "low",
        }),
      }),
    );
    expect(send).toHaveBeenCalledWith({
      from: "reports@example.com",
      to: ["team@example.com"],
      subject: "Report",
      text: "weekly report",
    });
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("jira"))).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/pages/projects/weekly-report-2026/deployments"),
      expect.objectContaining({ method: "POST", body: expect.any(FormData) }),
    );
    const deploymentCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes("/pages/projects/weekly-report-2026/deployments"),
    );
    const deploymentForm = deploymentCall?.[1]?.body;
    expect(deploymentForm).toBeInstanceOf(FormData);
    if (!(deploymentForm instanceof FormData)) throw new Error("Expected deployment form data");
    expect(deploymentForm.get("manifest")).toBe(
      JSON.stringify({
        "/index.html": await crypto.subtle
          .digest("SHA-256", new TextEncoder().encode("<main>Weekly report</main>"))
          .then((digest) =>
            [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
          ),
      }),
    );
    expect(artifacts.get).toHaveBeenCalledWith("weekly-report-2026");
    expect(artifacts.create).not.toHaveBeenCalled();
    expect(git.push).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://account-id.artifacts.cloudflare.net/git/team-macteam/weekly-report-2026.git",
        ref: "main",
        force: true,
      }),
    );
    expect(revokeToken).toHaveBeenCalledWith("artifact-token?expires=1");
  });

  it("uses a decider to revisit a cycle and select one of its outgoing instances", async () => {
    const cyclicDocument: WorkflowDocument = {
      schemaVersion: 1,
      name: "Decider cycle",
      nodes: [
        document.nodes[0]!,
        {
          id: "decide",
          type: "decider",
          position: { x: 100, y: 0 },
          data: {
            label: "Choose",
            description: "",
            model: "@cf/test/model",
            prompt: "Choose a route.",
          },
        },
        {
          id: "loop",
          type: "output",
          position: { x: 200, y: 0 },
          data: {
            label: "Investigate",
            description: "",
            output: { type: "text", format: "markdown" },
          },
        },
        {
          id: "done",
          type: "output",
          position: { x: 200, y: 100 },
          data: { label: "Finish", description: "", output: { type: "text", format: "markdown" } },
        },
      ],
      edges: [
        { id: "jira-decide", source: "jira", target: "decide" },
        { id: "decide-loop", source: "decide", target: "loop" },
        { id: "loop-decide", source: "loop", target: "decide" },
        { id: "decide-done", source: "decide", target: "done" },
      ],
    };
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const aiRun = vi
      .fn()
      .mockResolvedValueOnce({ response: JSON.stringify({ nextInstanceId: "loop" }) })
      .mockResolvedValueOnce({ response: JSON.stringify({ nextInstanceId: "done" }) });
    const actionUpdates: Array<{ id: string; nodeId: string; invocation: number; status: string }> =
      [];
    const recordAction = vi.fn(async (request: Request) => {
      actionUpdates.push(await request.json());
      return new Response(null, { status: 204 });
    });
    const env = {
      AI: { run: aiRun },
      BROWSER_SESSION: {
        idFromName: vi.fn(() => "browser-object"),
        get: vi.fn(() => ({ fetch: recordAction })),
      },
    } as unknown as Env;
    const stepDo = vi.fn((_name: string, _config: unknown, callback: () => Promise<string>) =>
      callback(),
    );
    const runner = new WorkflowRunner({} as ExecutionContext, env);

    const result = await runner.run(
      {
        payload: { browserSessionId: "browser-id", source: JSON.stringify(cyclicDocument) },
        timestamp: new Date(),
        instanceId: "instance-id",
        workflowName: "workflow-runner",
      },
      { do: stepDo } as unknown as WorkflowStep,
    );

    expect(result).toMatchObject({
      outputs: { loop: expect.any(String), done: expect.any(String) },
    });
    const loopOutput = JSON.parse((result as { outputs: { loop: string } }).outputs.loop) as Record<
      string,
      unknown
    >;
    expect(loopOutput).toMatchObject({
      nextInstanceId: "loop",
      inputs: {
        jira: { issues: expect.arrayContaining([expect.objectContaining({ key: "DEMO-102" })]) },
      },
    });
    expect(stepDo.mock.calls.map(([name]) => name)).toEqual([
      "run 0 input jira",
      "run 1 decider decide",
      "run 2 output loop",
      "run 3 decider decide",
      "run 4 output done",
    ]);
    expect(actionUpdates.filter(({ status }) => status === "completed")).toEqual([
      expect.objectContaining({ id: "instance-id:0", nodeId: "jira", invocation: 0 }),
      expect.objectContaining({ id: "instance-id:1", nodeId: "decide", invocation: 1 }),
      expect.objectContaining({ id: "instance-id:2", nodeId: "loop", invocation: 2 }),
      expect.objectContaining({ id: "instance-id:3", nodeId: "decide", invocation: 3 }),
      expect.objectContaining({ id: "instance-id:4", nodeId: "done", invocation: 4 }),
    ]);
    expect(actionUpdates.filter(({ nodeId }) => nodeId === "decide")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          logs: expect.arrayContaining([
            expect.objectContaining({
              type: "ai-chat",
              role: "user",
              content: expect.stringContaining("Possible outputs:"),
            }),
            { type: "ai-chat", role: "assistant", content: '{"nextInstanceId":"loop"}' },
            { type: "decision", nextInstanceId: "loop" },
          ]),
        }),
        expect.objectContaining({
          logs: expect.arrayContaining([
            expect.objectContaining({
              type: "ai-chat",
              role: "user",
              content: expect.stringContaining("Possible outputs:"),
            }),
            { type: "ai-chat", role: "assistant", content: '{"nextInstanceId":"done"}' },
            { type: "decision", nextInstanceId: "done" },
          ]),
        }),
      ]),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(aiRun).toHaveBeenCalledWith(
      "@cf/test/model",
      expect.objectContaining({
        prompt: expect.stringMatching(
          /Possible outputs:[\s\S]*"instanceId": "loop"[\s\S]*"instanceId": "done"[\s\S]*Emit only the raw JSON object: no Markdown, no code fences, no commentary, and no text before or after the JSON\./u,
        ),
      }),
    );
  });

  it("does not include the decider response in invalid JSON errors", async () => {
    const invalidDocument: WorkflowDocument = {
      schemaVersion: 1,
      name: "Invalid JSON decision",
      nodes: [
        {
          id: "decide",
          type: "decider",
          position: { x: 0, y: 0 },
          data: {
            label: "Choose",
            description: "Choose an allowed output.",
            model: "@cf/test/model",
            prompt: "Choose.",
          },
        },
        {
          id: "allowed",
          type: "output",
          position: { x: 100, y: 0 },
          data: { label: "Allowed", description: "", output: { type: "text", format: "markdown" } },
        },
      ],
      edges: [{ id: "choice", source: "decide", target: "allowed" }],
    };
    const actionUpdates: Array<{
      status: string;
      error?: string;
      logs?: ReadonlyArray<{ type: string; message?: string }>;
    }> = [];
    const env = {
      AI: { run: vi.fn().mockResolvedValue({ response: "I choose allowed." }) },
      BROWSER_SESSION: {
        idFromName: vi.fn().mockReturnValue("object-id"),
        get: vi.fn().mockReturnValue({
          fetch: vi.fn(async (request: Request) => {
            actionUpdates.push(await request.json());
            return new Response(null, { status: 204 });
          }),
        }),
      },
    } as unknown as Env;
    const step = {
      do: (_name: string, _config: unknown, callback: () => Promise<string>) => callback(),
    } as unknown as WorkflowStep;

    await expect(
      new WorkflowRunner({} as ExecutionContext, env).run(
        {
          payload: { browserSessionId: "browser-id", source: JSON.stringify(invalidDocument) },
          timestamp: new Date(),
          instanceId: "instance-id",
          workflowName: "workflow-runner",
        },
        step,
      ),
    ).rejects.toThrow(/^Decider decide did not return valid JSON$/u);

    expect(actionUpdates.findLast(({ status }) => status === "failed")).toMatchObject({
      error: "Decider decide did not return valid JSON",
      logs: expect.arrayContaining([
        { type: "error", message: "Decider decide did not return valid JSON" },
      ]),
    });
  });

  it("reads a decider decision from an OpenAI text completion envelope", async () => {
    const decisionDocument: WorkflowDocument = {
      schemaVersion: 1,
      name: "Text completion decision",
      nodes: [
        {
          id: "decide",
          type: "decider",
          position: { x: 0, y: 0 },
          data: { label: "Choose", description: "", model: "@cf/test/model", prompt: "Choose." },
        },
        {
          id: "allowed",
          type: "output",
          position: { x: 100, y: 0 },
          data: { label: "Allowed", description: "", output: { type: "text", format: "markdown" } },
        },
      ],
      edges: [{ id: "choice", source: "decide", target: "allowed" }],
    };
    const aiRun = vi
      .fn()
      .mockResolvedValue({
        choices: [{ finish_reason: "stop", text: '{"nextInstanceId":"allowed"}' }],
      });
    const env = { AI: { run: aiRun } } as unknown as Env;
    const step = {
      do: (_name: string, _config: unknown, callback: () => Promise<string>) => callback(),
    } as unknown as WorkflowStep;

    await expect(
      new WorkflowRunner({} as ExecutionContext, env).run(
        {
          payload: { browserSessionId: "browser-id", source: JSON.stringify(decisionDocument) },
          timestamp: new Date(),
          instanceId: "instance-id",
          workflowName: "workflow-runner",
        },
        step,
      ),
    ).resolves.toMatchObject({ outputs: { allowed: expect.anything() } });
    expect(aiRun).toHaveBeenCalledWith(
      "@cf/test/model",
      expect.objectContaining({ max_tokens: 1_024, reasoning_effort: "low" }),
    );
  });

  it("reads the final JSON object after reasoning-model output", async () => {
    const decisionDocument: WorkflowDocument = {
      schemaVersion: 1,
      name: "Reasoning decision",
      nodes: [
        {
          id: "decide",
          type: "decider",
          position: { x: 0, y: 0 },
          data: { label: "Choose", description: "", model: "@cf/test/model", prompt: "Choose." },
        },
        {
          id: "connector-kimi",
          type: "output",
          position: { x: 100, y: 0 },
          data: {
            label: "Investigate",
            description: "",
            output: { type: "text", format: "markdown" },
          },
        },
      ],
      edges: [{ id: "choice", source: "decide", target: "connector-kimi" }],
    };
    const logs: Array<{ logs?: ReadonlyArray<{ type: string; content?: string }> }> = [];
    const env = {
      AI: {
        run: vi
          .fn()
          .mockResolvedValue({
            response:
              'The issue needs investigation, so choose connector-kimi.assistantfinal{"nextInstanceId":"connector-kimi"}',
          }),
      },
      BROWSER_SESSION: {
        idFromName: vi.fn().mockReturnValue("object-id"),
        get: vi.fn().mockReturnValue({
          fetch: vi.fn(async (request: Request) => {
            logs.push(await request.json());
            return new Response(null, { status: 204 });
          }),
        }),
      },
    } as unknown as Env;
    const step = {
      do: (_name: string, _config: unknown, callback: () => Promise<string>) => callback(),
    } as unknown as WorkflowStep;

    await expect(
      new WorkflowRunner({} as ExecutionContext, env).run(
        {
          payload: { browserSessionId: "browser-id", source: JSON.stringify(decisionDocument) },
          timestamp: new Date(),
          instanceId: "instance-id",
          workflowName: "workflow-runner",
        },
        step,
      ),
    ).resolves.toMatchObject({ outputs: { "connector-kimi": expect.anything() } });
    const completed = logs.findLast(({ logs: actionLogs }) => actionLogs !== undefined);
    expect(completed?.logs).toContainEqual({
      type: "ai-chat",
      role: "assistant",
      content:
        'The issue needs investigation, so choose connector-kimi.assistantfinal{"nextInstanceId":"connector-kimi"}',
    });
  });

  it("fails when a decider returns an instance ID that is not an outgoing choice", async () => {
    const invalidDocument: WorkflowDocument = {
      schemaVersion: 1,
      name: "Invalid decision",
      nodes: [
        {
          id: "decide",
          type: "decider",
          position: { x: 0, y: 0 },
          data: { label: "Choose", description: "", model: "@cf/test/model", prompt: "Choose." },
        },
        {
          id: "allowed",
          type: "output",
          position: { x: 100, y: 0 },
          data: { label: "Allowed", description: "", output: { type: "text", format: "markdown" } },
        },
      ],
      edges: [{ id: "choice", source: "decide", target: "allowed" }],
    };
    const env = {
      AI: { run: vi.fn().mockResolvedValue({ response: '{"nextInstanceId":"missing"}' }) },
    } as unknown as Env;
    const step = {
      do: (_name: string, _config: unknown, callback: () => Promise<string>) => callback(),
    } as unknown as WorkflowStep;
    const runner = new WorkflowRunner({} as ExecutionContext, env);

    await expect(
      runner.run(
        {
          payload: { browserSessionId: "browser-id", source: JSON.stringify(invalidDocument) },
          timestamp: new Date(),
          instanceId: "instance-id",
          workflowName: "workflow-runner",
        },
        step,
      ),
    ).rejects.toThrow("Decider decide returned an invalid next instance ID");
  });
});
