import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  WorkflowEntrypoint: class {
    protected env: unknown;

    constructor(_context: unknown, env: unknown) {
      this.env = env;
    }
  },
}));

import type { WorkflowDocument } from "../shared/workflow-document.ts";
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
        model: "@cf/test/model",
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
          projectName: "weekly-report",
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
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input : input.url,
      );
      if (url.hostname === "jira.example.com") {
        return Response.json({ issues: [{ key: "TEAM-1" }] });
      }
      if (url.pathname.endsWith("/workers/observability/telemetry/query")) {
        return Response.json({ result: { events: [{ message: "ok" }] } });
      }
      if (init?.method === undefined) return Response.json({}, { status: 404 });
      if (url.pathname.endsWith("/deployments")) {
        return Response.json({ success: true, result: { url: "https://deployment.pages.dev" } });
      }
      return Response.json({ success: true, result: {} });
    });
    const aiRun = vi.fn().mockResolvedValue({ response: "weekly report" });
    const send = vi.fn().mockResolvedValue({ messageId: "message-1" });
    const env = {
      AI: { run: aiRun },
      SEND_EMAIL: { send },
      EMAIL_FROM: "reports@example.com",
      CLOUDFLARE_API_TOKEN: "cloudflare-token",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
    } as unknown as Env;
    const stepDo = vi.fn(async (_name: string, _config: unknown, callback: () => Promise<string>) =>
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
        site: { projectName: "weekly-report", deployment: { url: "https://deployment.pages.dev" } },
      },
    });
    expect(stepDo).toHaveBeenCalledTimes(8);
    expect(aiRun).toHaveBeenCalledWith(
      "@cf/test/model",
      expect.objectContaining({ prompt: expect.stringContaining('"TEAM-1"') }),
    );
    expect(aiRun).toHaveBeenCalledWith(
      "@cf/test/model",
      expect.objectContaining({ prompt: expect.stringContaining('"ai": "weekly report"') }),
    );
    expect(send).toHaveBeenCalledWith({
      from: "reports@example.com",
      to: ["team@example.com"],
      subject: "Report",
      text: "weekly report",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: "/rest/api/3/search/jql" }),
      { headers: { Accept: "application/json" } },
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/pages/projects/weekly-report/deployments"),
      expect.objectContaining({ method: "POST", body: expect.any(FormData) }),
    );
  });
});
