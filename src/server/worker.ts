import { Effect, Result, Schema } from "effect";
import {
  AssistantConversationHistory,
  SaveWorkflowSourceRequest,
  WorkflowSourceResponse,
} from "../shared/workflow-schema.ts";
import {
  formatWorkflowForEditor,
  layoutWorkflowAsTree,
  parseWorkflowDocument,
} from "../shared/workflow-document.ts";
import { accessConfig, verifyAccessJwt, type AccessIdentity } from "./access.ts";

const BROWSER_COOKIE = "__Host-team_browser";
const WORKFLOW_SOURCE_KEY = "workflowSource";
const WORKFLOW_INSTANCES_KEY = "workflowInstances";
const ASSISTANT_HISTORY_KEY = "assistantHistory";
const MAX_SAVED_CHAT_MESSAGES = 50;

export { WorkflowRunner } from "./workflow.ts";
import type { JsonValue, WorkflowRequest } from "./workflow.ts";

type AssetsBinding = { fetch(request: Request): Promise<Response> };
type BrowserSessionNamespace = DurableObjectNamespace;
export type WorkflowActionLog =
  | { readonly type: "message"; readonly message: string }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "ai-chat"; readonly role: "user" | "assistant"; readonly content: string }
  | { readonly type: "decision"; readonly nextInstanceId: string };
export type WorkflowActionRecord = {
  readonly id: string;
  readonly invocation: number;
  readonly nodeId: string;
  readonly nodeType: string;
  readonly label: string;
  readonly status: "queued" | "running" | "completed" | "failed";
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly error?: string;
  readonly logs?: ReadonlyArray<WorkflowActionLog>;
};

type WorkflowInstanceRecord = {
  readonly id: string;
  readonly createdAt: string;
  readonly actions?: ReadonlyArray<WorkflowActionRecord>;
};

type WorkflowActionUpdate = WorkflowActionRecord & { readonly workflowInstanceId: string };

export type Env = {
  readonly ASSETS: AssetsBinding;
  readonly BROWSER_SESSION: BrowserSessionNamespace;
  readonly WORKFLOW_REGISTRY: R2Bucket;
  readonly WORKFLOW: Workflow<WorkflowRequest>;
  readonly AI: Ai;
  readonly SEND_EMAIL: SendEmail;
  readonly EMAIL_FROM: string;
  readonly CLOUDFLARE_API_TOKEN?: string;
  readonly CLOUDFLARE_ACCOUNT_ID?: string;
  readonly AI_GATEWAY_ID?: string;
  // Turnstile keeps the public site usable while protecting expensive actions.
  // The site key is public; the secret is set with `wrangler secret put`.
  readonly TURNSTILE_SITE_KEY?: string;
  readonly TURNSTILE_SECRET_KEY?: string;
  // Zero Trust (Access) gates the admin-only area. Both are safe to store as
  // plain vars: the team domain and audience tag are not secrets.
  readonly ACCESS_TEAM_DOMAIN?: string;
  readonly ACCESS_AUD?: string;
};

const TURNSTILE_HEADER = "cf-turnstile-response";
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

type AssistantMessage = { role: "user" | "assistant"; content: string };
type AssistantMode = "workflow" | "text";
const MAX_WORKFLOW_REPAIR_ATTEMPTS = 3;

async function uploadWorkflowToRegistry(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be JSON" }, { status: 400 });
  }

  const decoded = Schema.decodeUnknownResult(SaveWorkflowSourceRequest)(body);
  if (Result.isFailure(decoded)) {
    return Response.json({ error: "Request must contain JSONC source" }, { status: 400 });
  }
  const parsed = parseWorkflowDocument(decoded.success.source);
  if (Result.isFailure(parsed)) {
    return Response.json({ error: parsed.failure.message }, { status: 422 });
  }

  const slug =
    parsed.success.name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-|-$/gu, "") || "workflow";
  const key = `workflows/${slug}.jsonc`;
  await env.WORKFLOW_REGISTRY.put(key, decoded.success.source, {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { name: parsed.success.name },
  });
  return Response.json({ key });
}

const WORKFLOW_SCHEMA_PROMPT = `COMPLETE WORKFLOW JSON SCHEMA AND OPTION CATALOG:
The root object must be exactly:
{
  "schemaVersion": 1,
  "name": "non-empty string",
  "nodes": [node, ...],
  "edges": [{ "id": "non-empty unique string", "source": "existing node id", "target": "existing node id" }, ...]
}

Every node has { "id": "non-empty unique string", "type": one of the types below, "position": { "x": number, "y": number }, "data": data for that type }.

ALL SUPPORTED NODE TYPES AND CONFIGURATION OPTIONS:
1. trigger data: { "label": "non-empty string", "description": "string", "trigger": triggerConfig }
   triggerConfig is exactly one of:
   - { "type": "manual", "payload": "string containing the payload template" }
   - { "type": "scheduled", "cron": "non-empty cron string", "payload": "string containing the payload template" }
   - { "type": "reactive", "event": "non-empty event name", "payload": "string containing the payload template" }
2. input data: { "label": "non-empty string", "description": "string", "input": inputConfig }
   inputConfig is exactly one of:
   - { "type": "jira", "url": "valid absolute URL", "jql": "non-empty JQL string" }
   - { "type": "workers-observability", "url": "valid absolute URL", "accountId": "non-empty string", "query": "non-empty query string" }
3. connector data is exactly one of:
   - { "label": "non-empty string", "connectorType": "ai-transform", "model": "non-empty model name", "prompt": "non-empty string", "bindings": [{ "name": "non-empty string", "sourceNodeId": "existing node id", "selector": "string" }, ...] }
   - { "label": "non-empty string", "connectorType": "query-logs", "bindings": [{ "name": "non-empty string", "sourceNodeId": "existing node id", "selector": "string" }, ...] }
   A query-logs connector accepts JSON shaped { "query": "non-empty string" } and returns a JSON list of demo logs.
4. decider data: { "label": "non-empty string", "description": "string", "model": "non-empty model name", "prompt": "non-empty string" }
5. output data: { "label": "non-empty string", "description": "string", "output": outputConfig }
   outputConfig is exactly one of:
   - { "type": "text", "format": "markdown" }
   - { "type": "csv", "delimiter": "non-empty string", "includeHeaders": boolean }
   - { "type": "emails", "recipients": ["non-empty email address or recipient string", ...], "subject": "non-empty string" }
   - { "type": "site", "projectName": "non-empty string", "files": [{ "path": "non-empty string", "content": "string" }, ...], "runtime": "sandbox" or "container", "database": "durable-object" or "d1", "bindings": [{ "name": "non-empty string", "sourceNodeId": "existing node id" }, ...] }

Do not add properties or enum values absent from this catalog. Every edge endpoint and every connector/site binding sourceNodeId must reference a node in nodes.`;

function assistantSystemPrompt(
  mode: AssistantMode,
  workflow: unknown,
  validationError?: string,
): string {
  const invalidWorkflowInstruction =
    validationError === undefined
      ? ""
      : `\n\nTHE CURRENT WORKFLOW IS INVALID. Repair it while applying the user's request. The response must be a complete valid workflow.\nVALIDATION ERROR:\n${validationError}`;
  const context = `This product is a visual Cloudflare workflow builder. Its canvas is backed by a versioned JSON/JSONC document. It supports manual, scheduled, and reactive triggers; Jira and Workers Observability inputs; Workers AI connector and decider nodes; and text, CSV, email, and generated-site outputs.\n\nCURRENT WORKFLOW${validationError === undefined ? "" : " (RAW INVALID JSONC)"}:\n${typeof workflow === "string" ? workflow : JSON.stringify(workflow, null, 2)}${invalidWorkflowInstruction}`;
  if (mode === "text") {
    return `You are the knowledgeable text assistant inside this workflow builder. Answer the user's questions clearly using the product context and current workflow below. Explain possible edits, but do not claim to apply changes and do not generate a replacement workflow unless explicitly asked to show an example. Respond ONLY with JSON shaped {"message":"your answer"}; never include source.\n\n${context}`;
  }
  return `You are the workflow-generation assistant inside this visual workflow builder. Create or edit workflows from natural-language requests. If the current workflow is invalid, repair it as part of the requested edit instead of refusing the request. If essential details are ambiguous and different choices would materially change the workflow, ask one concise clarifying question and respond ONLY with {"message":"your question","clarification":true}; do not include source. Otherwise, return the COMPLETE updated workflow, never a patch or fragment. Preserve schemaVersion 1, use unique node and edge IDs, ensure every edge endpoint and binding sourceNodeId exists, and organize nodes as a top-down tree with branches spaced apart. Use valid absolute URLs and use @cf/meta/llama-3.3-70b-instruct-fp8-fast as the default AI model. Do not invent fields or node types. Respond ONLY with JSON shaped {"message":"brief summary","source":{the complete workflow as a nested JSON object}}. Never encode source as a string. The source field is required for every non-clarification response.\n\n${WORKFLOW_SCHEMA_PROMPT}\n\n${context}`;
}

function workflowRepairPrompt(
  workflow: unknown,
  proposedSource: string,
  validationError: string,
): string {
  return `You are repairing an invalid workflow produced by another assistant. Return the COMPLETE corrected workflow and preserve the user's intended change. Fix every schema and graph validation problem, including the one reported below. Respond ONLY with JSON shaped {"message":"brief summary","source":{the complete repaired workflow as a nested JSON object}}. Never encode source as a string and never ask a clarifying question.\n\nVALIDATION ERROR:\n${validationError}\n\nCURRENT VALID WORKFLOW:\n${JSON.stringify(workflow, null, 2)}\n\nINVALID PROPOSED WORKFLOW:\n${proposedSource}\n\n${WORKFLOW_SCHEMA_PROMPT}`;
}

function parseModelJson(text: string): unknown {
  const unwrapped = text
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "")
    .trim();
  try {
    return JSON.parse(unwrapped);
  } catch {
    const start = unwrapped.indexOf("{");
    const end = unwrapped.lastIndexOf("}");
    if (start === -1 || end <= start) return undefined;
    try {
      return JSON.parse(unwrapped.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
}

function extractAssistantJson(
  response: unknown,
): { message: string; source?: string; clarification?: boolean } | undefined {
  const text =
    typeof response === "string"
      ? response
      : typeof response === "object" && response !== null && "response" in response
        ? String(response.response)
        : undefined;
  if (text === undefined) return undefined;
  const value = parseModelJson(text);
  if (typeof value !== "object" || value === null || !("message" in value)) return undefined;
  const source = (value as { source?: unknown }).source;
  return {
    message: String(value.message),
    ...((value as { clarification?: unknown }).clarification === true
      ? { clarification: true }
      : {}),
    ...(typeof source === "string"
      ? { source }
      : typeof source === "object" && source !== null
        ? { source: JSON.stringify(source) }
        : {}),
  };
}

async function handleAssistant(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST")
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const body = (await request.json().catch(() => {})) as
    | { messages?: unknown; source?: unknown; mode?: unknown }
    | undefined;
  if (body === undefined || typeof body.source !== "string" || !Array.isArray(body.messages))
    return Response.json(
      { error: "Request must include messages and workflow source" },
      { status: 400 },
    );
  const parsed = parseWorkflowDocument(body.source);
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

  const mode: AssistantMode = body.mode === "text" ? "text" : "workflow";
  if (body.mode !== undefined && body.mode !== "workflow" && body.mode !== "text")
    return Response.json({ error: "Assistant mode must be workflow or text" }, { status: 400 });
  const currentWorkflow = Result.isSuccess(parsed) ? parsed.success : body.source;
  const currentValidationError = Result.isFailure(parsed) ? parsed.failure.message : undefined;
  const system = assistantSystemPrompt(mode, currentWorkflow, currentValidationError);
  try {
    const result = await env.AI.run(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      {
        messages: [{ role: "system", content: system }, ...messages],
        response_format: { type: "json_object" },
        max_tokens: 8192,
        temperature: 0.2,
      },
      env.AI_GATEWAY_ID === undefined ? undefined : { gateway: { id: env.AI_GATEWAY_ID } },
    );
    const answer = extractAssistantJson(result);
    if (answer === undefined)
      return Response.json({ error: "The model returned an unreadable response" }, { status: 502 });
    if (mode === "workflow" && answer.source === undefined && answer.clarification !== true)
      return Response.json({ error: "The model did not return workflow JSON" }, { status: 502 });
    if (mode === "text") delete answer.source;
    if (answer.source !== undefined) {
      let proposedSource = answer.source;
      let updated = parseWorkflowDocument(proposedSource);
      for (
        let attempt = 1;
        Result.isFailure(updated) && attempt <= MAX_WORKFLOW_REPAIR_ATTEMPTS;
        attempt += 1
      ) {
        const repairResult = await env.AI.run(
          "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          {
            messages: [
              {
                role: "system",
                content: workflowRepairPrompt(
                  currentWorkflow,
                  proposedSource,
                  updated.failure.message,
                ),
              },
              {
                role: "user",
                content: `Repair the proposed workflow now. This is repair attempt ${attempt} of ${MAX_WORKFLOW_REPAIR_ATTEMPTS}.`,
              },
            ],
            response_format: { type: "json_object" },
            max_tokens: 8192,
            temperature: 0.1,
          },
          env.AI_GATEWAY_ID === undefined ? undefined : { gateway: { id: env.AI_GATEWAY_ID } },
        );
        const repairedAnswer = extractAssistantJson(repairResult);
        if (repairedAnswer?.source === undefined) continue;
        proposedSource = repairedAnswer.source;
        updated = parseWorkflowDocument(proposedSource);
      }
      if (Result.isFailure(updated))
        return Response.json(
          {
            error: `The model proposed an invalid workflow and could not repair it after ${MAX_WORKFLOW_REPAIR_ATTEMPTS} attempts`,
          },
          { status: 422 },
        );
      // Keep model output out of the editor until it has passed both validation and
      // the human-readable formatting stage used by the default workflow.
      answer.source = formatWorkflowForEditor(layoutWorkflowAsTree(updated.success));
    }
    const { clarification: _, ...response } = answer;
    return Response.json(response);
  } catch {
    return Response.json({ error: "The AI assistant is unavailable" }, { status: 502 });
  }
}

/* oxlint-disable eslint/max-classes-per-file -- Durable Object and typed request errors share this worker module */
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
    if (/^[0-9a-f-]{36}$/iu.test(value)) return value;
  }
  return undefined;
}

function browserCookie(browserId: string): string {
  return `${BROWSER_COOKIE}=${browserId}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

/** Public runtime configuration safe to expose to the browser. */
function handlePublicConfig(env: Env): Response {
  return Response.json({ turnstileSiteKey: env.TURNSTILE_SITE_KEY ?? null });
}

/**
 * Verify a Turnstile token when a secret is configured. When no secret is set
 * (local development, tests) verification is skipped so the public site keeps
 * working; once a secret exists a valid token becomes mandatory.
 */
async function verifyTurnstile(request: Request, env: Env): Promise<boolean> {
  const secret = env.TURNSTILE_SECRET_KEY;
  if (secret === undefined || secret === "") return true;
  const token = request.headers.get(TURNSTILE_HEADER);
  if (token === null || token === "") return false;
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip !== null) form.append("remoteip", ip);
  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, { method: "POST", body: form });
    if (!response.ok) return false;
    const outcome = (await response.json()) as { success?: boolean };
    return outcome.success === true;
  } catch {
    return false;
  }
}

function readNamedCookie(request: Request, name: string): string | undefined {
  for (const item of (request.headers.get("Cookie") ?? "").split(";")) {
    const separator = item.indexOf("=");
    if (separator === -1 || item.slice(0, separator).trim() !== name) continue;
    const value = item.slice(separator + 1).trim();
    if (value !== "") return value;
  }
  return undefined;
}

/**
 * Enforce Cloudflare Access on a request. Returns the authenticated identity, or
 * a `Response` to send back when the caller is not authorized. When Access is
 * not configured the request is allowed through with a development identity so
 * the admin area remains reachable locally without locking anyone out.
 */
async function requireAccess(request: Request, env: Env): Promise<AccessIdentity | Response> {
  const config = accessConfig(env);
  if (config === undefined) return { email: "dev@localhost", subject: "local-development" };
  const token =
    request.headers.get("Cf-Access-Jwt-Assertion") ?? readNamedCookie(request, "CF_Authorization");
  if (token === undefined || token === "") {
    return Response.json({ error: "Cloudflare Access authentication required" }, { status: 401 });
  }
  const identity = await verifyAccessJwt(token, config);
  if (identity === undefined) {
    return Response.json({ error: "Invalid Cloudflare Access credentials" }, { status: 403 });
  }
  return identity;
}

/** Handle admin-only API routes behind Cloudflare Access. */
async function handleAdmin(request: Request, env: Env, url: URL): Promise<Response> {
  const auth = await requireAccess(request, env);
  if (auth instanceof Response) return auth;
  if (url.pathname === "/api/admin/whoami") {
    return Response.json({
      email: auth.email,
      subject: auth.subject,
      accessEnforced: accessConfig(env) !== undefined,
    });
  }
  return Response.json({ error: "Not found" }, { status: 404 });
}

async function startWorkflow(request: Request, env: Env): Promise<Response> {
  if (!(await verifyTurnstile(request, env))) {
    return Response.json({ error: "Turnstile verification failed" }, { status: 403 });
  }

  let payload: JsonValue = null;
  const requestBody = await request.text();
  if (requestBody !== "") {
    try {
      payload = JSON.parse(requestBody) as JsonValue;
    } catch {
      return Response.json({ error: "Request body must be valid JSON" }, { status: 400 });
    }
  }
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
    params: { browserSessionId, source: decoded.success.source, payload },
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
    if (url.pathname === "/api/assistant-history") {
      if (request.method === "GET") {
        const stored = yield* Effect.tryPromise({
          try: () => this.state.storage.get<unknown>(ASSISTANT_HISTORY_KEY),
          catch: () => new BrowserSessionStorageError({ operation: "read" }),
        });
        if (stored === undefined) {
          return Response.json(AssistantConversationHistory.make({ workflow: [], text: [] }));
        }
        const history = yield* Schema.decodeUnknownEffect(AssistantConversationHistory)(
          stored,
        ).pipe(Effect.mapError(() => new BrowserSessionStorageError({ operation: "read" })));
        return Response.json(history);
      }
      if (request.method === "PUT") {
        const body = yield* Effect.tryPromise({
          try: () => request.json(),
          catch: () => new BrowserSessionRequestError({ message: "Request body must be JSON" }),
        });
        const history = yield* Schema.decodeUnknownEffect(AssistantConversationHistory)(body).pipe(
          Effect.mapError(
            () => new BrowserSessionRequestError({ message: "Invalid assistant history" }),
          ),
        );
        yield* Effect.tryPromise({
          try: () =>
            this.state.storage.put(
              ASSISTANT_HISTORY_KEY,
              AssistantConversationHistory.make({
                workflow: history.workflow.slice(-MAX_SAVED_CHAT_MESSAGES),
                text: history.text.slice(-MAX_SAVED_CHAT_MESSAGES),
              }),
            ),
          catch: () => new BrowserSessionStorageError({ operation: "write" }),
        });
        return Response.json({ ok: true });
      }
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, PUT" } });
    }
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
        const existing = records.findIndex(({ id }) => id === record.id);
        const next = [...records];
        if (existing === -1) next.unshift(record);
        else next[existing] = { ...next[existing], ...record };
        yield* Effect.tryPromise({
          try: () => this.state.storage.put(WORKFLOW_INSTANCES_KEY, next),
          catch: () => new BrowserSessionStorageError({ operation: "write" }),
        });
        return new Response(null, { status: 204 });
      }
    }

    if (url.pathname === "/actions" && request.method === "PUT") {
      const update = (yield* Effect.tryPromise({
        try: () => request.json(),
        catch: () => new BrowserSessionRequestError({ message: "Request body must be JSON" }),
      })) as WorkflowActionUpdate;
      if (
        typeof update.workflowInstanceId !== "string" ||
        typeof update.id !== "string" ||
        typeof update.nodeId !== "string"
      ) {
        return yield* Effect.fail(
          new BrowserSessionRequestError({ message: "Invalid workflow action" }),
        );
      }
      const records =
        (yield* Effect.tryPromise({
          try: () => this.state.storage.get<Array<WorkflowInstanceRecord>>(WORKFLOW_INSTANCES_KEY),
          catch: () => new BrowserSessionStorageError({ operation: "read" }),
        })) ?? [];
      let matched = false;
      const next = records.map((record) => {
        if (record.id !== update.workflowInstanceId) return record;
        matched = true;
        const { workflowInstanceId: _, ...action } = update;
        const actions = [...(record.actions ?? [])];
        const existing = actions.findIndex(({ id }) => id === action.id);
        if (existing === -1) actions.push(action);
        else actions[existing] = { ...actions[existing], ...action };
        actions.sort((left, right) => left.invocation - right.invocation);
        return { ...record, actions };
      });
      if (!matched) {
        const { workflowInstanceId: id, ...action } = update;
        next.unshift({ id, createdAt: new Date().toISOString(), actions: [action] });
      }
      yield* Effect.tryPromise({
        try: () => this.state.storage.put(WORKFLOW_INSTANCES_KEY, next),
        catch: () => new BrowserSessionStorageError({ operation: "write" }),
      });
      return new Response(null, { status: 204 });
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

/** Serve the SPA, gating the admin document behind Access when configured. */
async function serveAdminDocument(request: Request, env: Env): Promise<Response> {
  const auth = await requireAccess(request, env);
  if (auth instanceof Response) return auth;
  return env.ASSETS.fetch(request);
}

/** Handle API requests and delegate all other routes to the Vite-built SPA. */
export default {
  fetch(request: Request, env: Env): Response | Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({ status: "ok" });
    }

    if (url.pathname === "/api/config") {
      return handlePublicConfig(env);
    }

    if (url.pathname === "/api/admin" || url.pathname.startsWith("/api/admin/")) {
      return handleAdmin(request, env, url);
    }

    if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
      return serveAdminDocument(request, env);
    }

    if (url.pathname === "/api/browser-session") {
      return handleBrowserSession(request, env);
    }

    if (url.pathname === "/api/assistant-history") {
      return handleBrowserSession(request, env);
    }

    if (url.pathname === "/api/registry") {
      return uploadWorkflowToRegistry(request, env);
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
