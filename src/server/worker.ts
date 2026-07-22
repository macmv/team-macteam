import { Effect, Result, Schema } from "effect";
import { SaveWorkflowSourceRequest, WorkflowSourceResponse } from "../shared/workflow-schema.ts";
import { parseWorkflowDocument, serializeWorkflowDocument } from "../shared/workflow-document.ts";

const BROWSER_COOKIE = "__Host-team_browser";
const WORKFLOW_SOURCE_KEY = "workflowSource";
const WORKFLOW_INSTANCES_KEY = "workflowInstances";

export { WorkflowRunner } from "./workflow.ts";
import type { WorkflowRequest } from "./workflow.ts";

type AssetsBinding = { fetch(request: Request): Promise<Response> };
type BrowserSessionNamespace = DurableObjectNamespace;
type WorkflowInstanceRecord = { readonly id: string; readonly createdAt: string };

export type Env = {
  readonly ASSETS: AssetsBinding;
  readonly BROWSER_SESSION: BrowserSessionNamespace;
  readonly WORKFLOW: Workflow<WorkflowRequest>;
  readonly AI: Ai;
  readonly SEND_EMAIL: SendEmail;
  readonly EMAIL_FROM: string;
  readonly CLOUDFLARE_API_TOKEN?: string;
  readonly CLOUDFLARE_ACCOUNT_ID?: string;
  readonly AI_GATEWAY_ID?: string;
};

type AssistantMessage = { role: "user" | "assistant"; content: string };

function extractAssistantJson(response: unknown): { message: string; source?: string } | undefined {
  const text =
    typeof response === "string"
      ? response
      : typeof response === "object" && response !== null && "response" in response
        ? String(response.response)
        : undefined;
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
    if (typeof value !== "object" || value === null || !("message" in value)) return undefined;
    const source = (value as { source?: unknown }).source;
    return { message: String(value.message), ...(typeof source === "string" ? { source } : {}) };
  } catch {
    return undefined;
  }
}

async function handleAssistant(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST")
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const body = (await request.json().catch(() => undefined)) as
    | { messages?: unknown; source?: unknown }
    | undefined;
  if (body === undefined || typeof body.source !== "string" || !Array.isArray(body.messages))
    return Response.json(
      { error: "Request must include messages and workflow source" },
      { status: 400 },
    );
  const parsed = parseWorkflowDocument(body.source);
  if (Result.isFailure(parsed))
    return Response.json({ error: "The current workflow is invalid" }, { status: 400 });
  const messages = body.messages
    .filter(
      (item): item is AssistantMessage =>
        typeof item === "object" &&
        item !== null &&
        ((item as AssistantMessage).role === "user" ||
          (item as AssistantMessage).role === "assistant") &&
        typeof (item as AssistantMessage).content === "string",
    )
    .slice(-12);
  if (messages.length === 0)
    return Response.json({ error: "At least one message is required" }, { status: 400 });

  const system = `You are the AI copilot inside a visual workflow builder. You can answer questions and directly edit the workflow. The workflow schema is represented by the current valid JSON below. Preserve schemaVersion 1 and only use the node shapes already present. Inputs may be jira or workers-observability; connectors use a Workers AI model, prompt, and bindings; outputs may be text, csv, emails, or site. When asked to create or edit, return the COMPLETE updated workflow as JSON (not JSONC) in source. Keep node IDs unique, all edge endpoints valid, and lay nodes left-to-right. Respond ONLY with JSON shaped {"message":"brief explanation","source":"complete JSON string when changed"}. Omit source when no edit is needed.\n\nCURRENT WORKFLOW:\n${JSON.stringify(parsed.success)}`;
  try {
    const result = await env.AI.run(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      { messages: [{ role: "system", content: system }, ...messages] },
      env.AI_GATEWAY_ID === undefined ? undefined : { gateway: { id: env.AI_GATEWAY_ID } },
    );
    const answer = extractAssistantJson(result);
    if (answer === undefined)
      return Response.json({ error: "The model returned an unreadable response" }, { status: 502 });
    if (answer.source !== undefined) {
      const updated = parseWorkflowDocument(answer.source);
      if (Result.isFailure(updated))
        return Response.json(
          { error: "The model proposed an invalid workflow; no changes were applied" },
          { status: 422 },
        );
      answer.source = serializeWorkflowDocument(updated.success);
    }
    return Response.json(answer);
  } catch {
    return Response.json({ error: "The AI assistant is unavailable" }, { status: 502 });
  }
}

class BrowserSessionRequestError extends Schema.TaggedErrorClass<BrowserSessionRequestError>()(
  "BrowserSessionRequestError",
  { message: Schema.String },
) {}

class BrowserSessionStorageError extends Schema.TaggedErrorClass<BrowserSessionStorageError>()(
  "BrowserSessionStorageError",
  { operation: Schema.Literals(["read", "write", "delete"]) },
) {}

function readCookie(request: Request, name: string): string | undefined {
  for (const item of (request.headers.get("Cookie") ?? "").split(";")) {
    const separator = item.indexOf("=");
    if (separator === -1 || item.slice(0, separator).trim() !== name) continue;
    const value = item.slice(separator + 1).trim();
    if (/^[0-9a-f-]{36}$/i.test(value)) return value;
  }
  return undefined;
}

function browserCookie(browserId: string): string {
  return `${BROWSER_COOKIE}=${browserId}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

async function startWorkflow(request: Request, env: Env): Promise<Response> {
  const existingBrowserId = readCookie(request, BROWSER_COOKIE);
  const browserSessionId = existingBrowserId ?? crypto.randomUUID();
  const sessionId = env.BROWSER_SESSION.idFromName(`v1:${browserSessionId}`);
  const storedResponse = await env.BROWSER_SESSION.get(sessionId).fetch(
    new Request(new URL("/api/browser-session", request.url), { method: "GET" }),
  );
  if (!storedResponse.ok) {
    return Response.json({ error: "Workflow storage is unavailable" }, { status: 503 });
  }
  const stored = await storedResponse.json<unknown>();
  const decoded = Schema.decodeUnknownResult(WorkflowSourceResponse)(stored);
  if (Result.isFailure(decoded) || decoded.success.source === null) {
    return Response.json({ error: "Save a valid workflow before running it" }, { status: 400 });
  }

  const instance = await env.WORKFLOW.create({
    id: crypto.randomUUID(),
    params: { browserSessionId, source: decoded.success.source },
  });
  await env.BROWSER_SESSION.get(sessionId).fetch(
    new Request("https://browser-session/instances", {
      method: "POST",
      body: JSON.stringify({ id: instance.id, createdAt: new Date().toISOString() }),
    }),
  );
  const headers = new Headers({ "Content-Type": "application/json" });
  if (existingBrowserId === undefined)
    headers.append("Set-Cookie", browserCookie(browserSessionId));

  return new Response(JSON.stringify({ instanceId: instance.id }), { status: 202, headers });
}

async function workflowInstances(
  request: Request,
  env: Env,
  instanceId?: string,
): Promise<Response> {
  const browserId = readCookie(request, BROWSER_COOKIE);
  if (browserId === undefined)
    return Response.json(instanceId === undefined ? [] : { error: "Instance not found" }, {
      status: instanceId === undefined ? 200 : 404,
    });
  const sessionObjectId = env.BROWSER_SESSION.idFromName(`v1:${browserId}`);
  const stored = await env.BROWSER_SESSION.get(sessionObjectId).fetch(
    "https://browser-session/instances",
  );
  const records = await stored.json<Array<WorkflowInstanceRecord>>();
  const selected =
    instanceId === undefined ? records : records.filter(({ id }) => id === instanceId);
  if (instanceId !== undefined && selected.length === 0)
    return Response.json({ error: "Instance not found" }, { status: 404 });

  const instances = await Promise.all(
    selected.map(async (record) => {
      const instance = await env.WORKFLOW.get(record.id);
      return { ...record, ...(await instance.status()) };
    }),
  );
  return Response.json(instanceId === undefined ? instances : instances[0]);
}

async function handleBrowserSession(request: Request, env: Env): Promise<Response> {
  const existingBrowserId = readCookie(request, BROWSER_COOKIE);
  const browserId = existingBrowserId ?? crypto.randomUUID();
  const id = env.BROWSER_SESSION.idFromName(`v1:${browserId}`);
  const response = await env.BROWSER_SESSION.get(id).fetch(request);

  if (existingBrowserId !== undefined) return response;

  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", browserCookie(browserId));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Store validated workflow source isolated to one browser session. */
export class BrowserSession {
  constructor(private readonly state: DurableObjectState) {}

  /** Handle browser-scoped workflow storage requests. */
  async fetch(request: Request): Promise<Response> {
    const result = await Effect.runPromise(Effect.result(this.handle(request)));
    return Result.match(result, {
      onSuccess: (response) => response,
      onFailure: (failure) =>
        failure._tag === "BrowserSessionRequestError"
          ? Response.json({ error: failure.message }, { status: 400 })
          : Response.json({ error: "Workflow storage is unavailable" }, { status: 500 }),
    });
  }

  private readonly handle = Effect.fn("BrowserSession.handle")(function* (
    this: BrowserSession,
    request: Request,
  ) {
    const url = new URL(request.url);
    if (url.pathname === "/instances") {
      if (request.method === "GET") {
        const records = yield* Effect.tryPromise({
          try: () => this.state.storage.get<Array<WorkflowInstanceRecord>>(WORKFLOW_INSTANCES_KEY),
          catch: () => new BrowserSessionStorageError({ operation: "read" }),
        });
        return Response.json(records ?? []);
      }
      if (request.method === "POST") {
        const record = (yield* Effect.tryPromise({
          try: () => request.json(),
          catch: () => new BrowserSessionRequestError({ message: "Request body must be JSON" }),
        })) as WorkflowInstanceRecord;
        const records =
          (yield* Effect.tryPromise({
            try: () =>
              this.state.storage.get<Array<WorkflowInstanceRecord>>(WORKFLOW_INSTANCES_KEY),
            catch: () => new BrowserSessionStorageError({ operation: "read" }),
          })) ?? [];
        yield* Effect.tryPromise({
          try: () => this.state.storage.put(WORKFLOW_INSTANCES_KEY, [record, ...records]),
          catch: () => new BrowserSessionStorageError({ operation: "write" }),
        });
        return new Response(null, { status: 204 });
      }
    }

    if (request.method === "GET") {
      const stored = yield* Effect.tryPromise({
        try: () => this.state.storage.get<unknown>(WORKFLOW_SOURCE_KEY),
        catch: () => new BrowserSessionStorageError({ operation: "read" }),
      });
      if (stored === undefined) return Response.json(WorkflowSourceResponse.make({ source: null }));
      const source = yield* Schema.decodeUnknownEffect(Schema.String)(stored).pipe(
        Effect.mapError(() => new BrowserSessionStorageError({ operation: "read" })),
      );
      return Response.json(WorkflowSourceResponse.make({ source }));
    }

    if (request.method === "PUT") {
      const body = yield* Effect.tryPromise({
        try: () => request.json(),
        catch: () => new BrowserSessionRequestError({ message: "Request body must be JSON" }),
      });
      const update = yield* Schema.decodeUnknownEffect(SaveWorkflowSourceRequest)(body).pipe(
        Effect.mapError(
          () => new BrowserSessionRequestError({ message: "Request must contain JSONC source" }),
        ),
      );
      const parsed = parseWorkflowDocument(update.source);
      if (Result.isFailure(parsed)) {
        return yield* Effect.fail(
          new BrowserSessionRequestError({ message: parsed.failure.message }),
        );
      }
      yield* Effect.tryPromise({
        try: () => this.state.storage.put(WORKFLOW_SOURCE_KEY, update.source),
        catch: () => new BrowserSessionStorageError({ operation: "write" }),
      });
      return Response.json({ ok: true });
    }

    if (request.method === "DELETE") {
      yield* Effect.tryPromise({
        try: () => this.state.storage.deleteAll(),
        catch: () => new BrowserSessionStorageError({ operation: "delete" }),
      });
      return new Response(null, { status: 204 });
    }

    return new Response("Method not allowed", {
      status: 405,
      headers: { Allow: "GET, PUT, DELETE" },
    });
  });
}

/** Handle API requests and delegate all other routes to the Vite-built SPA. */
export default {
  fetch(request: Request, env: Env): Response | Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({ status: "ok" });
    }

    if (url.pathname === "/api/browser-session") {
      return handleBrowserSession(request, env);
    }

    if (url.pathname === "/api/workflows") {
      if (request.method === "POST") return startWorkflow(request, env);
      if (request.method === "GET") return workflowInstances(request, env);
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
    }

    if (url.pathname.startsWith("/api/workflows/") && request.method === "GET") {
      return workflowInstances(request, env, decodeURIComponent(url.pathname.slice(15)));
    }

    if (url.pathname === "/api/assistant") return handleAssistant(request, env);

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
