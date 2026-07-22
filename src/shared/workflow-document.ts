import { Result, Schema } from "effect";
import { parse, type ParseError } from "jsonc-parser";
import {
  WorkflowDocument as WorkflowDocumentSchema,
  type WorkflowDocument,
  type WorkflowNode,
} from "./workflow-schema.ts";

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

  const decoded = Schema.decodeUnknownResult(WorkflowDocumentSchema)(input);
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
          label: "Jira issues",
          description: "Import issues matching a JQL query",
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
          model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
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
          label: "AI decider",
          model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          prompt: "Choose the best next step from the available outputs.",
        },
      };
    case "output":
      return {
        id,
        type,
        position,
        data: {
          label: "Markdown report",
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
        "model": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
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
        "model": "kimi",
        "prompt": "make a log query",
        "bindings": []
      }
    },
    {
      "id": "connector-datadog",
      "type": "connector",
      "position": { "x": 640, "y": 560 },
      "data": {
        "label": "Fetch from Datadog",
        "model": "datadog",
        "prompt": "Fetch logs from Datadog using the supplied query.",
        "bindings": []
      }
    },
    {
      "id": "output-logs",
      "type": "output",
      "position": { "x": 360, "y": 720 },
      "data": {
        "label": "Logs",
        "description": "Logs returned from Datadog",
        "output": { "type": "text", "format": "markdown" }
      }
    }
  ],
  "edges": [
    { "id": "jira-decide", "source": "input-jira", "target": "connector-decide" },
    { "id": "decide-email", "source": "connector-decide", "target": "output-email" },
    { "id": "decide-kimi", "source": "connector-decide", "target": "connector-kimi" },
    { "id": "kimi-datadog", "source": "connector-kimi", "target": "connector-datadog" },
    { "id": "datadog-logs", "source": "connector-datadog", "target": "output-logs" },
    { "id": "logs-decide", "source": "output-logs", "target": "connector-decide" }
  ]
}
`;
