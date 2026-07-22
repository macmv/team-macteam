import { Result, Schema } from "effect";
import { parse, type ParseError } from "jsonc-parser";
import {
  WorkflowDocument as WorkflowDocumentSchema,
  type OutputNode,
  type WorkflowDocument,
  type WorkflowNode,
} from "./workflow-schema.ts";

const OUTPUT_DEFAULT_LABELS = {
  text: "Markdown output",
  csv: "Export CSV",
  emails: "Send Email",
  site: "Generate Site",
} as const;

function isDefaultOutputLabel(node: OutputNode): boolean {
  return (
    node.data.label === OUTPUT_DEFAULT_LABELS[node.data.output.type] ||
    (node.data.output.type === "text" && node.data.label === "Markdown report")
  );
}

export type { WorkflowDocument, WorkflowEdge, WorkflowNode } from "./workflow-schema.ts";

/** A failure to parse or validate a workflow JSONC document. */
export class ParseWorkflowDocumentError extends Schema.TaggedErrorClass<ParseWorkflowDocumentError>()(
  "ParseWorkflowDocumentError",
  { message: Schema.String, offset: Schema.optionalKey(Schema.Number) },
) {}

/** The result of parsing workflow JSONC. */
export type ParseWorkflowDocumentResult = Result.Result<
  WorkflowDocument,
  ParseWorkflowDocumentError
>;

function parseError(message: string, offset?: number): ParseWorkflowDocumentError {
  return offset === undefined
    ? new ParseWorkflowDocumentError({ message })
    : new ParseWorkflowDocumentError({ message, offset });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Backfill fields added after a document may have been persisted. Node schemas
 * gained required fields over time, so populate defaults before validation.
 * Once a document is re-serialized the fields are written back automatically.
 */
function backfillLegacyFields(input: unknown): unknown {
  if (!isRecord(input) || !Array.isArray(input.nodes)) return input;
  return {
    ...input,
    nodes: input.nodes.map((node) => {
      if (!isRecord(node) || !isRecord(node.data)) return node;
      if (node.type === "decider" && !("description" in node.data)) {
        return { ...node, data: { ...node.data, description: "" } };
      }
      if (node.type === "connector" && !("connectorType" in node.data)) {
        return { ...node, data: { ...node.data, connectorType: "ai-transform" } };
      }
      return node;
    }),
  };
}

function validateGraph(document: WorkflowDocument): ParseWorkflowDocumentResult {
  const nodeIds = new Set(document.nodes.map(({ id }) => id));
  if (nodeIds.size !== document.nodes.length) {
    return Result.fail(parseError("Node IDs must be unique"));
  }
  if (document.edges.some(({ source, target }) => !nodeIds.has(source) || !nodeIds.has(target))) {
    return Result.fail(parseError("Every edge must reference existing nodes"));
  }
  return Result.succeed(document);
}

/** Parse an unknown JSONC string into a typed Effect Schema workflow document. */
export function parseWorkflowDocument(source: string): ParseWorkflowDocumentResult {
  const syntaxErrors: Array<ParseError> = [];
  const input: unknown = parse(source, syntaxErrors, { allowTrailingComma: true });
  const firstSyntaxError = syntaxErrors[0];
  if (firstSyntaxError !== undefined) {
    return Result.fail(parseError("Invalid JSONC syntax", firstSyntaxError.offset));
  }

  const decoded = Schema.decodeUnknownResult(WorkflowDocumentSchema)(backfillLegacyFields(input));
  if (Result.isFailure(decoded)) {
    return Result.fail(parseError(decoded.failure.message));
  }
  return validateGraph(decoded.success);
}

/** Serialize a workflow document into editable JSONC. */
export function serializeWorkflowDocument(document: WorkflowDocument): string {
  const value = {
    schemaVersion: document.schemaVersion,
    name: document.name,
    nodes: document.nodes,
    edges: document.edges,
  };
  return `// This JSONC document is the source of truth for the canvas.\n${JSON.stringify(value, null, 2)}\n`;
}

/** Convert a validated AI workflow into the same human-readable JSONC used by the editor. */
export function formatWorkflowForEditor(document: WorkflowDocument): string {
  return serializeWorkflowDocument(document);
}

/** Arrange a generated workflow as a readable top-down tree, including cyclic graphs. */
export function layoutWorkflowAsTree(document: WorkflowDocument): WorkflowDocument {
  const outgoing = new Map(document.nodes.map(({ id }) => [id, [] as Array<string>]));
  const incomingCount = new Map(document.nodes.map(({ id }) => [id, 0]));
  for (const { source, target } of document.edges) {
    outgoing.get(source)?.push(target);
    incomingCount.set(target, (incomingCount.get(target) ?? 0) + 1);
  }

  const depth = new Map<string, number>();
  const placeComponent = (rootId: string) => {
    const queue = [rootId];
    depth.set(rootId, 0);
    for (let index = 0; index < queue.length; index += 1) {
      const nodeId = queue[index];
      if (nodeId === undefined) continue;
      const childDepth = (depth.get(nodeId) ?? 0) + 1;
      for (const target of outgoing.get(nodeId) ?? []) {
        if (depth.has(target)) continue;
        depth.set(target, childDepth);
        queue.push(target);
      }
    }
  };

  for (const { id } of document.nodes) {
    if (incomingCount.get(id) === 0 && !depth.has(id)) placeComponent(id);
  }
  // A component may be a pure cycle with no root. Seeding its first node still
  // produces a stable, readable tree while preserving the cycle's edges.
  for (const { id } of document.nodes) {
    if (!depth.has(id)) placeComponent(id);
  }

  const levels = new Map<number, Array<string>>();
  for (const { id } of document.nodes) {
    const nodeDepth = depth.get(id) ?? 0;
    const level = levels.get(nodeDepth) ?? [];
    level.push(id);
    levels.set(nodeDepth, level);
  }
  const widestLevel = Math.max(1, ...Array.from(levels.values(), ({ length }) => length));
  const positions = new Map<string, { x: number; y: number }>();
  for (const [nodeDepth, ids] of levels) {
    const leftOffset = ((widestLevel - ids.length) * 320) / 2;
    ids.forEach((id, index) => {
      positions.set(id, { x: 80 + leftOffset + index * 320, y: 40 + nodeDepth * 220 });
    });
  }

  return {
    ...document,
    nodes: document.nodes.map((node) => ({
      ...node,
      position: positions.get(node.id) ?? node.position,
    })),
  };
}

/** Apply an edit to a node's free-text label or description field. */
export function updateWorkflowNodeText(
  node: WorkflowNode,
  field: "label" | "description",
  value: string,
): WorkflowNode {
  switch (node.type) {
    case "trigger":
      return { ...node, data: { ...node.data, [field]: value } };
    case "input":
      return { ...node, data: { ...node.data, [field]: value } };
    case "connector":
      return { ...node, data: { ...node.data, label: value } };
    case "decider":
      return { ...node, data: { ...node.data, [field]: value } };
    case "output":
      return { ...node, data: { ...node.data, [field]: value } };
  }
}

/** Apply an edit to one of a node's typed configuration fields. */
export function updateWorkflowNodeDetail(
  node: WorkflowNode,
  field: string,
  value: string | boolean,
): WorkflowNode {
  switch (node.type) {
    case "trigger":
      if (field === "triggerType") {
        const trigger =
          value === "scheduled"
            ? { type: "scheduled" as const, cron: "0 9 * * 1", payload: "{}" }
            : value === "reactive"
              ? { type: "reactive" as const, event: "issue.updated", payload: "{}" }
              : { type: "manual" as const, payload: "{}" };
        return { ...node, data: { ...node.data, trigger } };
      }
      if (field === "payload")
        return {
          ...node,
          data: { ...node.data, trigger: { ...node.data.trigger, payload: String(value) } },
        };
      if (field === "cron" && node.data.trigger.type === "scheduled")
        return {
          ...node,
          data: { ...node.data, trigger: { ...node.data.trigger, cron: String(value) } },
        };
      if (field === "event" && node.data.trigger.type === "reactive")
        return {
          ...node,
          data: { ...node.data, trigger: { ...node.data.trigger, event: String(value) } },
        };
      return node;
    case "input":
      if (field === "inputType") {
        const input =
          value === "jira"
            ? {
                type: "jira" as const,
                url: new URL("https://jira.example.com"),
                jql: "project = TEAM",
              }
            : {
                type: "workers-observability" as const,
                url: new URL("https://api.cloudflare.com/client/v4"),
                accountId: "account-id",
                query: "events | limit 100",
              };
        return { ...node, data: { ...node.data, input } };
      }
      if (node.data.input.type === "jira") {
        if (field === "jql")
          return {
            ...node,
            data: { ...node.data, input: { ...node.data.input, jql: String(value) } },
          };
      } else {
        if (field === "accountId")
          return {
            ...node,
            data: { ...node.data, input: { ...node.data.input, accountId: String(value) } },
          };
        if (field === "query")
          return {
            ...node,
            data: { ...node.data, input: { ...node.data.input, query: String(value) } },
          };
      }
      return node;
    case "connector":
      if (field === "connectorType" && value === "query-logs")
        return {
          ...node,
          data: {
            label: node.data.label,
            connectorType: value,
            prompt: node.data.prompt,
            bindings: node.data.bindings,
          },
        };
      if (field === "connectorType" && value === "ai-transform")
        return {
          ...node,
          data: { ...node.data, connectorType: value, model: "@cf/zai-org/glm-4.7-flash" },
        };
      if (field === "model" && node.data.connectorType === "ai-transform")
        return { ...node, data: { ...node.data, model: String(value) } };
      if (field === "prompt") return { ...node, data: { ...node.data, prompt: String(value) } };
      return node;
    case "decider":
      if (field === "model") return { ...node, data: { ...node.data, model: String(value) } };
      if (field === "prompt") return { ...node, data: { ...node.data, prompt: String(value) } };
      return node;
    case "output":
      if (field === "outputType") {
        const output =
          value === "csv"
            ? { type: "csv" as const, delimiter: ",", includeHeaders: true }
            : value === "emails"
              ? {
                  type: "emails" as const,
                  recipients: ["team@example.com"],
                  subject: "Workflow output",
                }
              : value === "site"
                ? {
                    type: "site" as const,
                    projectName: "workflow-site",
                    files: [
                      {
                        path: "index.html",
                        content:
                          '<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><main id="app"></main><script type="module" src="/src/main.ts"></script></body></html>',
                      },
                      { path: "styles.css", content: "body { font-family: sans-serif; }" },
                      {
                        path: "src/main.ts",
                        content: "document.querySelector('#app')!.textContent = 'Generated site';",
                      },
                    ],
                    runtime: "sandbox" as const,
                    database: "durable-object" as const,
                    bindings: [],
                  }
                : { type: "text" as const, format: "markdown" as const };
        return {
          ...node,
          data: {
            ...node.data,
            label: isDefaultOutputLabel(node)
              ? OUTPUT_DEFAULT_LABELS[output.type]
              : node.data.label,
            output,
          },
        };
      }
      if (node.data.output.type === "csv") {
        if (field === "delimiter")
          return {
            ...node,
            data: { ...node.data, output: { ...node.data.output, delimiter: String(value) } },
          };
        if (field === "includeHeaders")
          return {
            ...node,
            data: { ...node.data, output: { ...node.data.output, includeHeaders: Boolean(value) } },
          };
      } else if (node.data.output.type === "emails") {
        if (field === "subject")
          return {
            ...node,
            data: { ...node.data, output: { ...node.data.output, subject: String(value) } },
          };
        if (field === "recipients")
          return {
            ...node,
            data: {
              ...node.data,
              output: {
                ...node.data.output,
                recipients: String(value)
                  .split(",")
                  .map((recipient) => recipient.trim())
                  .filter(Boolean),
              },
            },
          };
      } else if (node.data.output.type === "site") {
        if (field === "projectName")
          return {
            ...node,
            data: { ...node.data, output: { ...node.data.output, projectName: String(value) } },
          };
        if (field === "runtime" && (value === "sandbox" || value === "container"))
          return {
            ...node,
            data: { ...node.data, output: { ...node.data.output, runtime: value } },
          };
        if (field === "database" && (value === "durable-object" || value === "d1"))
          return {
            ...node,
            data: { ...node.data, output: { ...node.data.output, database: value } },
          };
      }
      return node;
  }
}

/** Construct a new node with defaults appropriate for its node type. */
export function makeWorkflowNode(
  type: WorkflowNode["type"],
  id: string,
  position: WorkflowNode["position"],
): WorkflowNode {
  switch (type) {
    case "trigger":
      return {
        id,
        type,
        position,
        data: {
          label: "Manual trigger",
          description: "Start this workflow on demand",
          trigger: { type: "manual", payload: "{}" },
        },
      };
    case "input":
      return {
        id,
        type,
        position,
        data: {
          label: "Demo issues",
          description: "Use built-in issue data without an external connection",
          input: { type: "jira", url: new URL("https://jira.example.com"), jql: "project = TEAM" },
        },
      };
    case "connector":
      return {
        id,
        type,
        position,
        data: {
          label: "AI transform",
          connectorType: "ai-transform",
          model: "@cf/zai-org/glm-4.7-flash",
          prompt: "Summarize the supplied issues as a concise weekly update.",
          bindings: [],
        },
      };
    case "decider":
      return {
        id,
        type,
        position,
        data: {
          label: "AI Decider",
          description: "Notes on how this decision should be made",
          model: "@cf/zai-org/glm-4.7-flash",
          prompt: "Choose the best next step from the available outputs.",
        },
      };
    case "output":
      return {
        id,
        type,
        position,
        data: {
          label: OUTPUT_DEFAULT_LABELS.text,
          description: "Publish the transformed result",
          output: { type: "text", format: "markdown" },
        },
      };
  }
}

/** Initial JSONC shown when a browser has no saved workflow. */
export const INITIAL_WORKFLOW_SOURCE = `// This JSONC document is the source of truth for the canvas.
{
  "schemaVersion": 1,
  "name": "Jira triage cycle",
  "nodes": [
    {
      "id": "input-jira",
      "type": "input",
      "position": { "x": 360, "y": 20 },
      "data": {
        "label": "Jira issues",
        "description": "Import issues matching a JQL query",
        "input": {
          "type": "jira",
          "url": "https://jira.example.com",
          "jql": "project = TEAM AND updated >= -7d"
        }
      }
    },
    {
      "id": "connector-decide",
      "type": "decider",
      "position": { "x": 360, "y": 180 },
      "data": {
        "label": "Decide what to do next",
        "description": "Send an email for routine updates; investigate with logs when something looks wrong.",
        "model": "@cf/zai-org/glm-4.7-flash",
        "prompt": "Decide whether to send an email or investigate the issue using logs."
      }
    },
    {
      "id": "output-email",
      "type": "output",
      "position": { "x": 80, "y": 380 },
      "data": {
        "label": "Send email",
        "description": "Email the Jira decision",
        "output": {
          "type": "emails",
          "recipients": ["team@example.com"],
          "subject": "Jira issue update"
        }
      }
    },
    {
      "id": "connector-kimi",
      "type": "connector",
      "position": { "x": 640, "y": 380 },
      "data": {
        "label": "Kimi",
        "connectorType": "ai-transform",
        "model": "kimi",
        "prompt": "Return a JSON object with a non-empty query field and no other text.",
        "bindings": []
      }
    },
    {
      "id": "connector-logs",
      "type": "connector",
      "position": { "x": 640, "y": 560 },
      "data": {
        "label": "Query demo logs",
        "connectorType": "query-logs",
        "prompt": "Read a JSON input containing a query and return matching logs.",
        "bindings": []
      }
    },
    {
      "id": "output-logs",
      "type": "output",
      "position": { "x": 360, "y": 720 },
      "data": {
        "label": "Logs",
        "description": "Demo logs returned by the query",
        "output": { "type": "text", "format": "markdown" }
      }
    }
  ],
  "edges": [
    { "id": "jira-decide", "source": "input-jira", "target": "connector-decide" },
    { "id": "decide-email", "source": "connector-decide", "target": "output-email" },
    { "id": "decide-kimi", "source": "connector-decide", "target": "connector-kimi" },
    { "id": "kimi-logs", "source": "connector-kimi", "target": "connector-logs" },
    { "id": "query-logs", "source": "connector-logs", "target": "output-logs" },
    { "id": "logs-decide", "source": "output-logs", "target": "connector-decide" }
  ]
}
`;
