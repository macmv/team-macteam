import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { Result, Schema } from "effect";
import {
  add as gitAdd,
  commit as gitCommit,
  init as gitInit,
  push as gitPush,
} from "isomorphic-git";
import http from "isomorphic-git/http/web";
import {
  parseWorkflowDocument,
  type WorkflowDocument,
  type WorkflowNode,
} from "../shared/workflow-document.ts";
import {
  AI_GATEWAY_AUTO_MODEL,
  type ConnectorNode,
  type CsvOutput,
  type DeciderNode,
  type EmailsOutput,
  type InputNode,
  type OutputNode,
  SiteOutput as SiteOutputSchema,
  type SiteOutput,
  type WorkersObservabilityInput,
} from "../shared/workflow-schema.ts";
import type { Env } from "./worker.ts";
import type { WorkflowActionLog, WorkflowActionRecord } from "./worker.ts";
import { buildConnectorPrompt, CONNECTOR_SYSTEM_PROMPT } from "./connector-prompt.ts";
import { MemoryFS } from "./memory-fs.ts";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/** The persisted source is passed by value so a run cannot change underneath an instance. */
export type WorkflowRequest = { readonly browserSessionId: string; readonly source: string };

type NodeResults = Record<string, JsonValue>;
type EmitLog = (log: WorkflowActionLog) => void;
type DeciderResult = {
  readonly nextInstanceId: string;
  readonly inputs: Record<string, JsonValue>;
};

const REMOTE_STEP = {
  retries: { limit: 3, delay: "2 seconds", backoff: "exponential" },
  timeout: "2 minutes",
} as const;

async function recordAction(
  env: Env,
  browserSessionId: string,
  workflowInstanceId: string,
  action: WorkflowActionRecord,
): Promise<void> {
  // Some unit tests exercise the runner with only the binding needed by the
  // node under test. Production always supplies BROWSER_SESSION.
  if (env.BROWSER_SESSION === undefined) return;
  const objectId = env.BROWSER_SESSION.idFromName(`v1:${browserSessionId}`);
  const response = await env.BROWSER_SESSION.get(objectId).fetch(
    new Request("https://browser-session/actions", {
      method: "PUT",
      body: JSON.stringify({ ...action, workflowInstanceId }),
    }),
  );
  if (!response.ok) throw new Error(`Unable to record workflow action ${action.id}`);
}

function requireEnv(value: string | undefined, name: string): string {
  if (value === undefined || value.length === 0) throw new Error(`${name} is not configured`);
  return value;
}

async function responseJson(response: Response, action: string): Promise<JsonValue> {
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1_000);
    throw new Error(`${action} failed with HTTP ${response.status}: ${detail}`);
  }
  return (await response.json()) as JsonValue;
}

function aiMessageContent(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2) ?? String(value);
}

function aiResponseContent(response: unknown): unknown {
  if (response === null || typeof response !== "object" || Array.isArray(response)) return response;
  if ("response" in response) return (response as { response: unknown }).response;
  if (!("choices" in response) || !Array.isArray((response as { choices: unknown }).choices))
    return response;

  const choice = (response as { choices: unknown[] }).choices[0];
  if (choice === null || typeof choice !== "object" || Array.isArray(choice)) return response;
  if ("text" in choice && typeof (choice as { text: unknown }).text === "string")
    return (choice as { text: string }).text;
  if ("message" in choice) {
    const message = (choice as { message: unknown }).message;
    if (message !== null && typeof message === "object" && !Array.isArray(message)) {
      const content = (message as { content?: unknown }).content;
      if (typeof content === "string") return content;
    }
  }
  return response;
}

function connectorResult(body: unknown): JsonValue {
  if (typeof body !== "string") return body as JsonValue;

  const marker = "assistantfinal";
  const markerIndex = body.lastIndexOf(marker);
  const finalContent = markerIndex === -1 ? body : body.slice(markerIndex + marker.length).trim();
  try {
    return JSON.parse(finalContent) as JsonValue;
  } catch {
    return finalContent;
  }
}

function parseDecisionBody(body: unknown): unknown {
  if (typeof body !== "string") return body;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    // Some reasoning models prepend analysis and an `assistantfinal` marker even
    // when instructed to emit JSON only. Walk backward through object starts so
    // the final valid JSON object can still be validated by the caller.
    for (let index = body.lastIndexOf("{"); index >= 0; index = body.lastIndexOf("{", index - 1)) {
      const candidate = body.slice(index).trim();
      try {
        return JSON.parse(candidate) as unknown;
      } catch {
        // Continue looking for an earlier object boundary.
      }
    }
    throw new Error("Invalid JSON decision");
  }
}

function apiEndpoint(base: URL, path: string): URL {
  const url = new URL(base.toString());
  url.pathname = `${url.pathname.replace(/\/$/u, "")}/${path.replace(/^\//u, "")}`;
  url.search = "";
  url.hash = "";
  return url;
}

const DEMO_ISSUES: JsonValue = {
  issues: [
    {
      key: "DEMO-101",
      fields: {
        summary: "Improve onboarding checklist",
        description: "Add setup verification and clearer first-run guidance.",
        status: { name: "In Progress" },
        priority: { name: "High" },
        assignee: { displayName: "Maya Chen" },
        labels: ["onboarding", "customer-experience"],
      },
    },
    {
      key: "DEMO-102",
      fields: {
        summary: "Investigate intermittent dashboard timeout",
        description: "The analytics dashboard occasionally times out for larger accounts.",
        status: { name: "To Do" },
        priority: { name: "Highest" },
        assignee: { displayName: "Jordan Lee" },
        labels: ["reliability", "analytics"],
      },
    },
    {
      key: "DEMO-103",
      fields: {
        summary: "Publish July release notes",
        description: "Summarize shipped workflow and reporting improvements.",
        status: { name: "Done" },
        priority: { name: "Medium" },
        assignee: { displayName: "Priya Shah" },
        labels: ["documentation"],
      },
    },
  ],
};

const DEMO_LOGS: JsonValue[] = [
  {
    timestamp: "2026-07-22T14:03:18.412Z",
    level: "error",
    service: "checkout-api",
    message: "Payment provider request timed out",
    requestId: "req_demo_01",
  },
  {
    timestamp: "2026-07-22T14:03:19.087Z",
    level: "warn",
    service: "checkout-api",
    message: "Retrying payment provider request",
    requestId: "req_demo_01",
  },
  {
    timestamp: "2026-07-22T14:04:02.731Z",
    level: "info",
    service: "orders-worker",
    message: "Order completed successfully",
    requestId: "req_demo_02",
  },
];

function readDemoIssues(): JsonValue {
  return DEMO_ISSUES;
}

async function readWorkersObservability(
  input: WorkersObservabilityInput,
  env: Env,
): Promise<JsonValue> {
  const url = apiEndpoint(
    input.url,
    `accounts/${encodeURIComponent(input.accountId)}/workers/observability/telemetry/query`,
  );
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${requireEnv(env.CLOUDFLARE_API_TOKEN, "CLOUDFLARE_API_TOKEN")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query: input.query }),
  });
  return responseJson(response, "Workers Observability query");
}

function tokenizeSelector(selector: string): Array<string | number> {
  if (selector === "" || selector === "$") return [];
  if (!selector.startsWith("$")) throw new Error(`Selector must start with $: ${selector}`);

  const tokens: Array<string | number> = [];
  const expression = selector.slice(1);
  const pattern =
    /\.([A-Za-z_$][\w$-]*)|\[(\d+)\]|\["((?:[^"\\]|\\.)*)"\]|\['((?:[^'\\]|\\.)*)'\]/guy;
  let offset = 0;
  while (offset < expression.length) {
    pattern.lastIndex = offset;
    const match = pattern.exec(expression);
    if (match === null) throw new Error(`Unsupported selector syntax: ${selector}`);
    if (match[1] !== undefined) tokens.push(match[1]);
    else if (match[2]) tokens.push(Number(match[2]));
    else {
      const quoted = (match[3] ?? match[4] ?? "").replaceAll('"', '\\"');
      tokens.push(JSON.parse(`"${quoted}"`) as string);
    }
    offset = pattern.lastIndex;
  }
  return tokens;
}

function selectValue(value: JsonValue, selector: string): JsonValue {
  let selected: JsonValue | undefined = value;
  for (const token of tokenizeSelector(selector)) {
    if (typeof token === "number") {
      selected = Array.isArray(selected) ? selected[token] : undefined;
    } else {
      selected =
        selected !== null && !Array.isArray(selected) && typeof selected === "object"
          ? selected[token]
          : undefined;
    }
    if (selected === undefined) throw new Error(`Selector did not match a value: ${selector}`);
  }
  return selected;
}

function sourceResult(results: NodeResults, sourceNodeId: string): JsonValue {
  const result = results[sourceNodeId];
  if (result === undefined)
    throw new Error(`Source node has not produced a result: ${sourceNodeId}`);
  return result;
}

async function runConnector(
  node: ConnectorNode,
  document: WorkflowDocument,
  results: NodeResults,
  env: Env,
  emitLog: EmitLog,
): Promise<JsonValue> {
  const explicitBindings = Object.fromEntries(
    node.data.bindings.map(({ name, sourceNodeId, selector }) => [
      name,
      selectValue(sourceResult(results, sourceNodeId), selector),
    ]),
  );
  const explicitlyBoundSources = new Set(
    node.data.bindings.map(({ sourceNodeId }) => sourceNodeId),
  );
  const connectedBindings = Object.fromEntries(
    document.edges
      .filter(({ source, target }) => target === node.id && !explicitlyBoundSources.has(source))
      .map(({ source }) => [source, sourceResult(results, source)]),
  );
  const bindings = { ...connectedBindings, ...explicitBindings };
  if (node.data.connectorType === "query-logs") {
    const values = Object.values(bindings);
    const input = values.length === 1 ? values[0]! : bindings;
    if (typeof input !== "string" || input.trim() === "") {
      throw new Error("Log query input must be a non-empty string");
    }
    emitLog({ type: "message", message: `Running demo log query: ${input}` });
    emitLog({ type: "message", message: `Returned ${DEMO_LOGS.length} demo logs` });
    return DEMO_LOGS;
  }
  const prompt = `${buildConnectorPrompt(document, node)}\n\nBindings:\n${JSON.stringify(bindings, null, 2)}`;
  emitLog({ type: "message", message: `Invoking ${node.data.model}` });
  emitLog({ type: "ai-chat", role: "user", content: prompt });
  if (node.data.model === AI_GATEWAY_AUTO_MODEL) {
    const response = await env.AI.gateway("default").run({
      provider: "compat",
      endpoint: "chat/completions",
      headers: {},
      query: {
        model: AI_GATEWAY_AUTO_MODEL,
        messages: [
          { role: "system", content: CONNECTOR_SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
        max_tokens: 1_024,
        reasoning_effort: "low",
      },
    });
    const body = await responseJson(response, "AI Gateway dynamic route");
    const content = aiResponseContent(body);
    emitLog({ type: "ai-chat", role: "assistant", content: aiMessageContent(content) });
    const result = connectorResult(content);
    emitLog({ type: "message", message: "Connector completed" });
    return result;
  }
  const response = (await env.AI.run(node.data.model, {
    messages: [
      { role: "system", content: CONNECTOR_SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ],
    max_tokens: 1_024,
    reasoning_effort: "low",
  })) as unknown;
  const content = aiResponseContent(response);
  emitLog({ type: "ai-chat", role: "assistant", content: aiMessageContent(content) });
  const result = connectorResult(content);
  emitLog({ type: "message", message: "Connector completed" });
  return result;
}

function availableIncomingResults(
  nodeId: string,
  document: WorkflowDocument,
  results: NodeResults,
): Record<string, JsonValue> {
  return Object.fromEntries(
    document.edges
      .filter(({ source, target }) => target === nodeId && results[source] !== undefined)
      .map(({ source }) => [source, results[source]!]),
  );
}

async function runDecider(
  node: DeciderNode,
  document: WorkflowDocument,
  results: NodeResults,
  env: Env,
  emitLog: EmitLog,
): Promise<DeciderResult> {
  const choices = document.edges
    .filter(({ source }) => source === node.id)
    .map(({ target }) => document.nodes.find(({ id }) => id === target)!)
    .map(({ id, type, data }) => ({ instanceId: id, type, label: data.label }));
  if (choices.length === 0) throw new Error(`Decider has no possible outputs: ${node.id}`);

  const inputs = availableIncomingResults(node.id, document, results);
  const prompt = `${node.data.prompt}

Inputs:
${JSON.stringify(inputs, null, 2)}

Possible outputs:
${JSON.stringify(choices, null, 2)}

Your entire response must be a single valid JSON object using exactly this shape: {"nextInstanceId":"<instanceId>"}. The value must be one of the instanceId values listed in Possible outputs. Emit only the raw JSON object: no Markdown, no code fences, no commentary, and no text before or after the JSON.`;
  emitLog({ type: "message", message: `Invoking ${node.data.model} for a decision` });
  emitLog({ type: "ai-chat", role: "user", content: prompt });
  const response = (await env.AI.run(node.data.model, {
    prompt,
    max_tokens: 1_024,
    reasoning_effort: "low",
    response_format: {
      type: "json_schema",
      json_schema: {
        type: "object",
        properties: {
          nextInstanceId: { type: "string", enum: choices.map(({ instanceId }) => instanceId) },
        },
        required: ["nextInstanceId"],
        additionalProperties: false,
      },
    },
  })) as unknown;
  const body = aiResponseContent(response);
  emitLog({ type: "ai-chat", role: "assistant", content: aiMessageContent(body) });

  let decision: unknown;
  try {
    decision = parseDecisionBody(body);
  } catch {
    throw new Error(`Decider ${node.id} did not return valid JSON`);
  }
  const nextInstanceId =
    decision !== null &&
    typeof decision === "object" &&
    !Array.isArray(decision) &&
    "nextInstanceId" in decision
      ? (decision as { nextInstanceId: unknown }).nextInstanceId
      : undefined;
  if (
    typeof nextInstanceId !== "string" ||
    !choices.some(({ instanceId }) => instanceId === nextInstanceId)
  ) {
    throw new Error(`Decider ${node.id} returned an invalid next instance ID`);
  }
  emitLog({ type: "decision", nextInstanceId });
  emitLog({ type: "message", message: `Selected ${nextInstanceId}` });
  return { nextInstanceId, inputs };
}

function incomingValue(
  document: WorkflowDocument,
  node: OutputNode,
  results: NodeResults,
): JsonValue {
  const sourceIds = document.edges
    .filter(({ target }) => target === node.id)
    .map(({ source }) => source);
  if (sourceIds.length === 0) throw new Error(`Output node has no incoming edge: ${node.id}`);
  if (sourceIds.length === 1) return sourceResult(results, sourceIds[0]!);
  return Object.fromEntries(sourceIds.map((source) => [source, sourceResult(results, source)]));
}

function textValue(value: JsonValue): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function csvCell(value: JsonValue, delimiter: string): string {
  const raw =
    value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  return raw.includes(delimiter) || /["\r\n]/u.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw;
}

function createCsv(value: JsonValue, output: CsvOutput): string {
  const items = Array.isArray(value) ? value : [value];
  const records = items.map((item) =>
    item !== null && !Array.isArray(item) && typeof item === "object" ? item : { value: item },
  );
  const headers = [...new Set(records.flatMap((record) => Object.keys(record)))];
  const rows = records.map((record) =>
    headers
      .map((header) => csvCell(record[header] ?? null, output.delimiter))
      .join(output.delimiter),
  );
  if (output.includeHeaders)
    rows.unshift(headers.map((header) => csvCell(header, output.delimiter)).join(output.delimiter));
  return rows.join("\n");
}

async function sendEmails(value: JsonValue, output: EmailsOutput, env: Env): Promise<JsonValue> {
  if (output.recipients.length === 0)
    throw new Error("Email output requires at least one recipient");
  const result = await env.SEND_EMAIL.send({
    from: requireEnv(env.EMAIL_FROM, "EMAIL_FROM"),
    to: [...output.recipients],
    subject: output.subject,
    text: textValue(value),
  });
  return {
    delivered: true,
    messageId: result.messageId ?? null,
    recipients: [...output.recipients],
  };
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

type CloudflareEnvelope = { success?: boolean; result?: JsonValue; errors?: JsonValue };

function siteProjectName(value: string): string {
  const normalized = value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 58)
    .replace(/-+$/u, "");
  return normalized || "generated-site";
}

function artifactsErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

function artifactRemote(env: Env, repository: string): string {
  const accountId = requireEnv(env.CLOUDFLARE_ACCOUNT_ID, "CLOUDFLARE_ACCOUNT_ID");
  const namespace = requireEnv(env.ARTIFACTS_NAMESPACE, "ARTIFACTS_NAMESPACE");
  return `https://${accountId}.artifacts.cloudflare.net/git/${encodeURIComponent(namespace)}/${encodeURIComponent(repository)}.git`;
}

async function artifactWriteCredential(
  env: Env,
  repository: string,
): Promise<{ readonly remote: string; readonly token: string }> {
  try {
    const repo = await env.ARTIFACTS.get(repository);
    const token = await repo.createToken("write", 3600);
    return { remote: artifactRemote(env, repository), token: token.plaintext };
  } catch (error) {
    if (artifactsErrorCode(error) !== "NOT_FOUND") throw error;
    try {
      const created = await env.ARTIFACTS.create(repository, {
        setDefaultBranch: "main",
        description: "Generated site source",
      });
      return { remote: created.remote, token: created.token };
    } catch (createError) {
      if (artifactsErrorCode(createError) !== "ALREADY_EXISTS") throw createError;
      const repo = await env.ARTIFACTS.get(repository);
      const token = await repo.createToken("write", 3600);
      return { remote: artifactRemote(env, repository), token: token.plaintext };
    }
  }
}

async function syncArtifactRepository(
  env: Env,
  repository: string,
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
): Promise<string> {
  const credential = await artifactWriteCredential(env, repository);
  const fs = new MemoryFS();
  const dir = "/site";
  try {
    await gitInit({ fs, dir, defaultBranch: "main" });
    for (const file of files) {
      await fs.promises.writeFile(`${dir}/${file.path}`, file.content);
      await gitAdd({ fs, dir, filepath: file.path });
    }
    const commit = await gitCommit({
      fs,
      dir,
      message: "Update generated site",
      author: { name: "Team MacTeam", email: "team-macteam@cloudflare.com" },
    });
    await gitPush({
      fs,
      http,
      dir,
      url: credential.remote,
      ref: "main",
      force: true,
      onAuth: () => ({ username: "x", password: credential.token.split("?expires=")[0] }),
    });
    return commit;
  } finally {
    const repo = await env.ARTIFACTS.get(repository).catch(() => null);
    await repo?.revokeToken(credential.token).catch(() => null);
  }
}

async function cloudflareApi(
  env: Env,
  path: string,
  init?: RequestInit,
  allowNotFound = false,
): Promise<CloudflareEnvelope | undefined> {
  const response = await fetch(`https://api.cloudflare.com/client/v4/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${requireEnv(env.CLOUDFLARE_API_TOKEN, "CLOUDFLARE_API_TOKEN")}`,
      ...init?.headers,
    },
  });
  if (allowNotFound && response.status === 404) return undefined;
  return (await responseJson(response, "Cloudflare API request")) as CloudflareEnvelope;
}

async function deploySite(output: SiteOutput, results: NodeResults, env: Env): Promise<JsonValue> {
  const accountId = requireEnv(env.CLOUDFLARE_ACCOUNT_ID, "CLOUDFLARE_ACCOUNT_ID");
  const projectName = siteProjectName(output.projectName);
  const project = encodeURIComponent(projectName);
  const projectPath = `accounts/${encodeURIComponent(accountId)}/pages/projects/${project}`;
  const bindings = Object.fromEntries(
    output.bindings.map(({ name, sourceNodeId }) => [name, sourceResult(results, sourceNodeId)]),
  );
  if (output.files.length === 0) throw new Error("Site output requires at least one source file");
  const files = output.files.map((file) => {
    if (file.path.startsWith("/") || file.path.split("/").includes("..")) {
      throw new Error(`Site file path must be repository-relative: ${file.path}`);
    }
    return {
      path: file.path,
      content: file.content.replaceAll("__SITE_BINDINGS__", JSON.stringify(bindings)),
    };
  });
  const artifactCommit = await syncArtifactRepository(env, projectName, files);
  const existing = await cloudflareApi(env, projectPath, undefined, true);
  if (existing === undefined) {
    await cloudflareApi(env, `accounts/${encodeURIComponent(accountId)}/pages/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: projectName, production_branch: "main" }),
    });
  }
  const manifest: Record<string, string> = {};
  const form = new FormData();
  for (const file of files) {
    const hash = await sha256(file.content);
    manifest[`/${file.path}`] = hash;
    const contentType = file.path.endsWith(".html")
      ? "text/html; charset=utf-8"
      : file.path.endsWith(".css")
        ? "text/css; charset=utf-8"
        : file.path.endsWith(".ts") || file.path.endsWith(".js")
          ? "text/javascript; charset=utf-8"
          : "text/plain; charset=utf-8";
    form.set(hash, new Blob([file.content], { type: contentType }), hash);
  }
  form.set("manifest", JSON.stringify(manifest));
  const deployment = await cloudflareApi(env, `${projectPath}/deployments`, {
    method: "POST",
    body: form,
  });
  return {
    projectName,
    artifact: { repository: projectName, commit: artifactCommit },
    deployment: deployment?.result ?? null,
  };
}

function generatedSiteOutput(value: JsonValue, configured: SiteOutput): SiteOutput {
  let candidate: unknown = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value);
    } catch {
      return configured;
    }
  }
  const decoded = Schema.decodeUnknownResult(SiteOutputSchema)(candidate);
  return Result.isSuccess(decoded) ? { ...configured, files: decoded.success.files } : configured;
}

function runOutput(
  node: OutputNode,
  document: WorkflowDocument,
  results: NodeResults,
  env: Env,
): JsonValue | Promise<JsonValue> {
  const value = incomingValue(document, node, results);
  switch (node.data.output.type) {
    case "text":
      return textValue(value);
    case "csv":
      return createCsv(value, node.data.output);
    case "emails":
      return sendEmails(value, node.data.output, env);
    case "site":
      return deploySite(generatedSiteOutput(value, node.data.output), results, env);
  }
}

function runInput(node: InputNode, env: Env): JsonValue | Promise<JsonValue> {
  switch (node.data.input.type) {
    case "jira":
      return readDemoIssues();
    case "workers-observability":
      return readWorkersObservability(node.data.input, env);
  }
}

function dependencies(document: WorkflowDocument, node: WorkflowNode): string[] {
  const ids = document.edges.filter(({ target }) => target === node.id).map(({ source }) => source);
  if (node.type === "connector")
    ids.push(...node.data.bindings.map(({ sourceNodeId }) => sourceNodeId));
  if (node.type === "output" && node.data.output.type === "site") {
    ids.push(...node.data.output.bindings.map(({ sourceNodeId }) => sourceNodeId));
  }
  return [...new Set(ids)];
}

function outgoingNodeIds(document: WorkflowDocument, nodeId: string): string[] {
  return document.edges.filter(({ source }) => source === nodeId).map(({ target }) => target);
}

function orderedNodes(document: WorkflowDocument): WorkflowNode[] {
  const byId = new Map(document.nodes.map((node) => [node.id, node]));
  const remaining = new Set(byId.keys());
  const ordered: WorkflowNode[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining].filter((id) =>
      dependencies(document, byId.get(id)!).every((dependency) => !remaining.has(dependency)),
    );
    if (ready.length === 0) throw new Error("Workflow graph contains a dependency cycle");
    for (const id of ready) {
      ordered.push(byId.get(id)!);
      remaining.delete(id);
    }
  }
  return ordered;
}

/** Execute every declared graph node as an individually durable Cloudflare Workflow step. */
export class WorkflowRunner extends WorkflowEntrypoint<Env, WorkflowRequest> {
  override async run(event: WorkflowEvent<WorkflowRequest>, step: WorkflowStep): Promise<unknown> {
    const parsed = parseWorkflowDocument(event.payload.source);
    if (Result.isFailure(parsed))
      throw new Error(`Invalid workflow document: ${parsed.failure.message}`);

    const document = parsed.success;
    const results: NodeResults = {};
    let invocation = 0;
    const executeNode = async (node: WorkflowNode): Promise<JsonValue> => {
      const invocationId = invocation++;
      const actionId = `${event.instanceId}:${invocationId}`;
      const baseAction = {
        id: actionId,
        invocation: invocationId,
        nodeId: node.id,
        nodeType: node.type,
        label: node.data.label,
      } as const;
      const logs: WorkflowActionLog[] = [];
      const emitLog: EmitLog = (log) => logs.push(log);
      await recordAction(this.env, event.payload.browserSessionId, event.instanceId, {
        ...baseAction,
        status: "queued",
      });
      // Keeping the durable step boundary to a string avoids RPC's recursive
      // serialization type limit while preserving arbitrary JSON node results.
      const resultJson = await step
        .do(
          `run ${invocationId} ${node.type} ${node.id}`,
          REMOTE_STEP,
          async (): Promise<string> => {
            await recordAction(this.env, event.payload.browserSessionId, event.instanceId, {
              ...baseAction,
              status: "running",
              startedAt: new Date().toISOString(),
            });
            let result: JsonValue = null;
            switch (node.type) {
              case "input":
                result = await runInput(node, this.env);
                break;
              case "connector":
                result = await runConnector(node, document, results, this.env, emitLog);
                break;
              case "decider":
                result = await runDecider(node, document, results, this.env, emitLog);
                break;
              case "output":
                result = await runOutput(node, document, results, this.env);
                break;
            }
            return JSON.stringify(result);
          },
        )
        .catch(async (cause: unknown) => {
          const error = cause instanceof Error ? cause.message : String(cause);
          logs.push({ type: "error", message: error });
          await recordAction(this.env, event.payload.browserSessionId, event.instanceId, {
            ...baseAction,
            status: "failed",
            completedAt: new Date().toISOString(),
            error,
            ...(logs.length > 0 ? { logs } : {}),
          });
          throw cause;
        });
      await recordAction(this.env, event.payload.browserSessionId, event.instanceId, {
        ...baseAction,
        status: "completed",
        completedAt: new Date().toISOString(),
        ...(logs.length > 0 ? { logs } : {}),
      });
      return JSON.parse(resultJson) as JsonValue;
    };

    if (document.nodes.some(({ type }) => type === "decider")) {
      const nodesById = new Map(document.nodes.map((node) => [node.id, node]));
      const targets = new Set(document.edges.map(({ target }) => target));
      const pending = document.nodes.filter(({ id }) => !targets.has(id)).map(({ id }) => id);
      if (pending.length === 0) throw new Error("Workflow with a decider must have an entry node");

      while (pending.length > 0) {
        const nodeId = pending.shift()!;
        const node = nodesById.get(nodeId)!;
        const result = await executeNode(node);
        results[node.id] = result;
        if (node.type === "decider") {
          pending.push((result as { nextInstanceId: string }).nextInstanceId);
        } else {
          pending.push(...outgoingNodeIds(document, node.id));
        }
      }
    } else {
      for (const node of orderedNodes(document)) {
        results[node.id] = await executeNode(node);
      }
    }

    return {
      browserSessionId: event.payload.browserSessionId,
      workflowName: document.name,
      outputs: Object.fromEntries(
        document.nodes.filter(({ type }) => type === "output").map(({ id }) => [id, results[id]]),
      ),
    };
  }
}
