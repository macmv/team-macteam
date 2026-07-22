import { afterEach, describe, expect, it, vi } from "vitest";
import { INITIAL_WORKFLOW_SOURCE } from "../shared/workflow-document.ts";

// oxlint-disable-next-line typescript/no-extraneous-class -- the production class extends this mock
vi.mock("cloudflare:workers", () => ({ WorkflowEntrypoint: class {} }));

import worker, { type Env } from "./worker.ts";

function createEnv(source: string | null = INITIAL_WORKFLOW_SOURCE, extra: Partial<Env> = {}) {
  const fetch = vi.fn((_request: Request) => Promise.resolve(Response.json({ source })));
  const get = vi.fn(() => ({ fetch }));
  const idFromName = vi.fn((name: string) => name as unknown as DurableObjectId);
  const status = vi.fn(() => Promise.resolve({ status: "running" }));
  const create = vi.fn(() => Promise.resolve({ id: "workflow-123", status }));
  const workflowGet = vi.fn(() => Promise.resolve({ id: "workflow-123", status }));
  const run = vi.fn(() =>
    Promise.resolve({ response: JSON.stringify({ message: "I updated the workflow.", source }) }),
  );
  const put = vi.fn(() => Promise.resolve());
  const env = {
    ASSETS: { fetch: () => Promise.resolve(new Response("client")) },
    BROWSER_SESSION: { idFromName, get },
    WORKFLOW_REGISTRY: { put },
    WORKFLOW: { create, get: workflowGet },
    AI: { run },
    AI_GATEWAY_ID: "test-gateway",
    ...extra,
  } as unknown as Env;
  return { env, fetch, get, idFromName, create, workflowGet, run, put };
}

const VALID_BROWSER_ID = "b67e5500-10b1-4af9-8420-1c5d2b42ab09";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("worker", () => {
  it("reports its health", async () => {
    const { env } = createEnv();
    const response = await worker.fetch(new Request("https://example.com/api/health"), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });

  it("uploads valid workflow source to the global R2 registry", async () => {
    const { env, put } = createEnv();
    const response = await worker.fetch(
      new Request("https://example.com/api/registry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: INITIAL_WORKFLOW_SOURCE }),
      }),
      env,
    );

    expect(response.status).toBe(200);
    const { key } = (await response.json()) as { key: string };
    expect(key).toMatch(/^workflows\/[a-z0-9-]+\.jsonc$/u);
    expect(put).toHaveBeenCalledWith(
      key,
      INITIAL_WORKFLOW_SOURCE,
      expect.objectContaining({ httpMetadata: { contentType: "application/json" } }),
    );
  });

  it("rejects invalid workflow source before uploading to R2", async () => {
    const { env, put } = createEnv();
    const response = await worker.fetch(
      new Request("https://example.com/api/registry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: '{"schemaVersion":1}' }),
      }),
      env,
    );

    expect(response.status).toBe(422);
    expect(put).not.toHaveBeenCalled();
  });

  it("delegates non-API requests to the client assets", async () => {
    const { env } = createEnv();
    const response = await worker.fetch(new Request("https://example.com/"), env);

    await expect(response.text()).resolves.toBe("client");
  });

  it("creates a browser session identity and routes it to its object", async () => {
    const { env, fetch, get, idFromName } = createEnv();
    const response = await worker.fetch(
      new Request("https://example.com/api/browser-session"),
      env,
    );

    const cookie = response.headers.get("Set-Cookie");
    expect(cookie).toMatch(
      /^__Host-team_browser=[0-9a-f-]{36}; Path=\/; HttpOnly; Secure; SameSite=Lax$/u,
    );
    expect(idFromName).toHaveBeenCalledWith(expect.stringMatching(/^v1:[0-9a-f-]{36}$/u));
    expect(get).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("reuses an existing valid browser identity without resetting its cookie", async () => {
    const { env, idFromName } = createEnv();
    const browserId = "b67e5500-10b1-4af9-8420-1c5d2b42ab09";
    const response = await worker.fetch(
      new Request("https://example.com/api/browser-session", {
        headers: { Cookie: `other=x; __Host-team_browser=${browserId}` },
      }),
      env,
    );

    expect(idFromName).toHaveBeenCalledWith(`v1:${browserId}`);
    expect(response.headers.has("Set-Cookie")).toBe(false);
  });

  it("routes CascadeAI history through the browser session", async () => {
    const { env, fetch } = createEnv();
    await worker.fetch(new Request("https://example.com/api/assistant-history"), env);

    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[0].url).toBe("https://example.com/api/assistant-history");
  });

  it("starts a workflow from a POST request", async () => {
    const { env, create, idFromName, fetch } = createEnv();
    const browserId = "b67e5500-10b1-4af9-8420-1c5d2b42ab09";
    const response = await worker.fetch(
      new Request("https://example.com/api/workflows", {
        method: "POST",
        headers: { Cookie: `__Host-team_browser=${browserId}` },
        body: JSON.stringify({ reportDate: "2026-07-22" }),
      }),
      env,
    );

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ instanceId: "workflow-123" });
    expect(create).toHaveBeenCalledWith({
      id: expect.any(String),
      params: {
        browserSessionId: browserId,
        source: INITIAL_WORKFLOW_SOURCE,
        payload: { reportDate: "2026-07-22" },
      },
    });
    expect(idFromName).toHaveBeenCalledWith(`v1:${browserId}`);
    expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ method: "GET" }));
  });

  it("rejects an invalid trigger payload", async () => {
    const { env, create } = createEnv();
    const response = await worker.fetch(
      new Request("https://example.com/api/workflows", { method: "POST", body: "{" }),
      env,
    );

    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a run when the browser has no saved workflow", async () => {
    const { env, create } = createEnv(null);
    const response = await worker.fetch(
      new Request("https://example.com/api/workflows", { method: "POST" }),
      env,
    );

    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("edits a workflow through Workers AI and AI Gateway", async () => {
    const { env, run } = createEnv();
    const response = await worker.fetch(
      new Request("https://example.com/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: INITIAL_WORKFLOW_SOURCE,
          mode: "workflow",
          messages: [{ role: "user", content: "Rename this workflow" }],
        }),
      }),
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      message: "I updated the workflow.",
      source: expect.stringMatching(
        /^\/\/ This JSONC document is the source of truth for the canvas\.\n\{\n  "schemaVersion": 1,/u,
      ),
    });
    expect(run).toHaveBeenCalledWith(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({
            content: expect.stringMatching(
              /COMPLETE WORKFLOW JSON SCHEMA AND OPTION CATALOG[\s\S]*"type": "workers-observability"[\s\S]*"runtime": "sandbox" or "container"[\s\S]*CURRENT WORKFLOW/u,
            ),
          }),
        ]),
        response_format: { type: "json_object" },
        max_tokens: 8192,
        temperature: 0.2,
      }),
      { gateway: { id: "test-gateway" } },
    );
  });

  it("lets CascadeAI repair and edit an invalid current workflow", async () => {
    const { env, run } = createEnv();
    run.mockResolvedValueOnce({
      response: JSON.stringify({
        message: "I repaired and updated the workflow.",
        source: JSON.parse(INITIAL_WORKFLOW_SOURCE.replace(/^\/\/.*\n/u, "")),
      }),
    });
    const invalidSource = '{"schemaVersion":1,"name":"Broken"}';
    const response = await worker.fetch(
      new Request("https://example.com/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: invalidSource,
          mode: "workflow",
          messages: [{ role: "user", content: "Add an email output" }],
        }),
      }),
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      message: "I repaired and updated the workflow.",
      source: expect.stringContaining('"schemaVersion": 1'),
    });
    expect(run).toHaveBeenCalledWith(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({
            content: expect.stringMatching(
              /CURRENT WORKFLOW \(RAW INVALID JSONC\)[\s\S]*"name":"Broken"[\s\S]*THE CURRENT WORKFLOW IS INVALID[\s\S]*VALIDATION ERROR/u,
            ),
          }),
        ]),
      }),
      { gateway: { id: "test-gateway" } },
    );
  });

  it("answers in text mode without applying workflow source", async () => {
    const { env, run } = createEnv();
    run.mockResolvedValueOnce({
      response: JSON.stringify({ message: "This workflow triages Jira issues." }),
    });
    const response = await worker.fetch(
      new Request("https://example.com/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: INITIAL_WORKFLOW_SOURCE,
          mode: "text",
          messages: [{ role: "user", content: "What does this do?" }],
        }),
      }),
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      message: "This workflow triages Jira issues.",
    });
    expect(run).toHaveBeenCalledWith(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({
            content: expect.stringContaining("knowledgeable text assistant"),
          }),
        ]),
      }),
      { gateway: { id: "test-gateway" } },
    );
  });

  it("asks for clarification without changing the workflow", async () => {
    const { env, run } = createEnv();
    run.mockResolvedValueOnce({
      response: JSON.stringify({
        message: "Which data source should the workflow use?",
        clarification: true,
      }),
    });
    const response = await worker.fetch(
      new Request("https://example.com/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: INITIAL_WORKFLOW_SOURCE,
          mode: "workflow",
          messages: [{ role: "user", content: "Make me a workflow" }],
        }),
      }),
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      message: "Which data source should the workflow use?",
    });
  });

  it("keeps repairing an invalid AI workflow edit until it is valid", async () => {
    const { env, run } = createEnv();
    run.mockResolvedValueOnce({
      response: JSON.stringify({ message: "Done", source: '{"schemaVersion":1}' }),
    });
    run.mockResolvedValueOnce({
      response: JSON.stringify({ message: "Still broken", source: '{"schemaVersion":1}' }),
    });
    run.mockResolvedValueOnce({
      response: JSON.stringify({
        message: "Repaired",
        source: JSON.parse(INITIAL_WORKFLOW_SOURCE.replace(/^\/\/.*\n/u, "")),
      }),
    });
    const response = await worker.fetch(
      new Request("https://example.com/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: INITIAL_WORKFLOW_SOURCE,
          messages: [{ role: "user", content: "Break it" }],
        }),
      }),
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      message: "Done",
      source: expect.stringContaining('"schemaVersion": 1'),
    });
    expect(run).toHaveBeenCalledTimes(3);
    expect(run).toHaveBeenLastCalledWith(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({
            content: expect.stringMatching(
              /VALIDATION ERROR[\s\S]*CURRENT VALID WORKFLOW[\s\S]*COMPLETE WORKFLOW JSON SCHEMA AND OPTION CATALOG/u,
            ),
          }),
        ]),
        temperature: 0.1,
      }),
      { gateway: { id: "test-gateway" } },
    );
  });

  it("does not apply an invalid AI workflow when its repair is also invalid", async () => {
    const { env, run } = createEnv();
    run.mockResolvedValue({
      response: JSON.stringify({ message: "Done", source: '{"schemaVersion":1}' }),
    });
    const response = await worker.fetch(
      new Request("https://example.com/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: INITIAL_WORKFLOW_SOURCE,
          messages: [{ role: "user", content: "Break it" }],
        }),
      }),
      env,
    );

    expect(response.status).toBe(422);
    expect(run).toHaveBeenCalledTimes(4);
    await expect(response.json()).resolves.toEqual({
      error: "The model proposed an invalid workflow and could not repair it after 3 attempts",
    });
  });
});

describe("public config", () => {
  it("exposes the configured Turnstile site key", async () => {
    const { env } = createEnv(INITIAL_WORKFLOW_SOURCE, { TURNSTILE_SITE_KEY: "0xSITEKEY" });
    const response = await worker.fetch(new Request("https://example.com/api/config"), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ turnstileSiteKey: "0xSITEKEY" });
  });

  it("reports a null site key when Turnstile is not configured", async () => {
    const { env } = createEnv();
    const response = await worker.fetch(new Request("https://example.com/api/config"), env);

    await expect(response.json()).resolves.toEqual({ turnstileSiteKey: null });
  });
});

describe("Turnstile protection", () => {
  function runRequest(env: Env, headers: Record<string, string>) {
    return worker.fetch(
      new Request("https://example.com/api/workflows", {
        method: "POST",
        headers: { Cookie: `__Host-team_browser=${VALID_BROWSER_ID}`, ...headers },
        body: JSON.stringify({ reportDate: "2026-07-22" }),
      }),
      env,
    );
  }

  it("rejects a run with a missing token when a secret is configured", async () => {
    const { env, create } = createEnv(INITIAL_WORKFLOW_SOURCE, { TURNSTILE_SECRET_KEY: "secret" });
    const response = await runRequest(env, {});

    expect(response.status).toBe(403);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a run when Turnstile reports the token is invalid", async () => {
    const siteverify = vi.fn(() => Promise.resolve(Response.json({ success: false })));
    vi.stubGlobal("fetch", siteverify);
    const { env, create } = createEnv(INITIAL_WORKFLOW_SOURCE, { TURNSTILE_SECRET_KEY: "secret" });

    const response = await runRequest(env, { "cf-turnstile-response": "bad-token" });

    expect(response.status).toBe(403);
    expect(create).not.toHaveBeenCalled();
    expect(siteverify).toHaveBeenCalledWith(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("starts a run when Turnstile accepts the token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ success: true }))),
    );
    const { env, create } = createEnv(INITIAL_WORKFLOW_SOURCE, { TURNSTILE_SECRET_KEY: "secret" });

    const response = await runRequest(env, { "cf-turnstile-response": "good-token" });

    expect(response.status).toBe(202);
    expect(create).toHaveBeenCalledOnce();
  });
});

describe("Zero Trust admin area", () => {
  it("allows admin access with a development identity when Access is unconfigured", async () => {
    const { env } = createEnv();
    const response = await worker.fetch(new Request("https://example.com/api/admin/whoami"), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      email: "dev@localhost",
      subject: "local-development",
      accessEnforced: false,
    });
  });

  it("requires Access credentials once configured", async () => {
    const { env } = createEnv(INITIAL_WORKFLOW_SOURCE, {
      ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
      ACCESS_AUD: "aud-tag",
    });
    const response = await worker.fetch(new Request("https://example.com/api/admin/whoami"), env);

    expect(response.status).toBe(401);
  });

  it("rejects invalid Access credentials", async () => {
    const { env } = createEnv(INITIAL_WORKFLOW_SOURCE, {
      ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
      ACCESS_AUD: "aud-tag",
    });
    const response = await worker.fetch(
      new Request("https://example.com/api/admin/whoami", {
        headers: { "Cf-Access-Jwt-Assertion": "a.b.c" },
      }),
      env,
    );

    expect(response.status).toBe(403);
  });

  it("gates the /admin document behind Access when configured", async () => {
    const { env } = createEnv(INITIAL_WORKFLOW_SOURCE, {
      ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
      ACCESS_AUD: "aud-tag",
    });
    const response = await worker.fetch(new Request("https://example.com/admin"), env);

    expect(response.status).toBe(401);
  });

  it("serves the /admin document publicly when Access is unconfigured", async () => {
    const { env } = createEnv();
    const response = await worker.fetch(new Request("https://example.com/admin"), env);

    await expect(response.text()).resolves.toBe("client");
  });
});
