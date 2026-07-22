import { parse, type ParseError } from "jsonc-parser";
import type { Edge, Node, XYPosition } from "@xyflow/react";

/** The kinds of steps available in a workflow. */
export type StepKind = "trigger" | "action" | "decision" | "delay";

/** Editable information attached to a workflow node. */
export type StepData = Record<string, unknown> & {
  readonly label: string;
  readonly kind: StepKind;
  readonly description: string;
};

/** A node rendered on the workflow canvas. */
export type WorkflowNode = Node<StepData, "step">;

/** An edge connecting two workflow nodes. */
export type WorkflowEdge = Edge;

/** The JSONC-backed workflow document. */
export type WorkflowDocument = {
  readonly name: string;
  readonly nodes: ReadonlyArray<WorkflowNode>;
  readonly edges: ReadonlyArray<WorkflowEdge>;
};

/** A failure to parse a workflow JSONC document. */
export class ParseWorkflowDocumentError extends Error {
  readonly _tag = "ParseWorkflowDocumentError" as const;

  constructor(
    message: string,
    readonly offset?: number,
  ) {
    super(message);
  }
}

/** The result of parsing workflow JSONC. */
export type ParseWorkflowDocumentResult =
  | { readonly _tag: "ok"; readonly value: WorkflowDocument }
  | { readonly _tag: "error"; readonly error: ParseWorkflowDocumentError };

const STEP_KINDS: ReadonlySet<string> = new Set(["trigger", "action", "decision", "delay"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePosition(value: unknown): XYPosition | undefined {
  if (!isRecord(value) || typeof value.x !== "number" || typeof value.y !== "number") {
    return undefined;
  }
  return { x: value.x, y: value.y };
}

function parseNode(value: unknown): WorkflowNode | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !isRecord(value.data)) return undefined;
  const position = parsePosition(value.position);
  const { label, kind, description } = value.data;
  if (
    position === undefined ||
    typeof label !== "string" ||
    typeof kind !== "string" ||
    !STEP_KINDS.has(kind) ||
    typeof description !== "string"
  ) {
    return undefined;
  }

  // SAFETY: membership in STEP_KINDS proves the string is one of the closed StepKind values.
  const parsedKind = kind as StepKind;
  return { id: value.id, type: "step", position, data: { label, kind: parsedKind, description } };
}

function parseEdge(value: unknown): WorkflowEdge | undefined {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.source !== "string" ||
    typeof value.target !== "string"
  ) {
    return undefined;
  }
  return { id: value.id, source: value.source, target: value.target, type: "smoothstep" };
}

function error(message: string, offset?: number): ParseWorkflowDocumentResult {
  return { _tag: "error", error: new ParseWorkflowDocumentError(message, offset) };
}

/** Parse an unknown JSONC string into a workflow document. */
export function parseWorkflowDocument(source: string): ParseWorkflowDocumentResult {
  const syntaxErrors: Array<ParseError> = [];
  const input: unknown = parse(source, syntaxErrors, { allowTrailingComma: true });
  const firstSyntaxError = syntaxErrors[0];
  if (firstSyntaxError !== undefined) return error("Invalid JSONC syntax", firstSyntaxError.offset);
  if (!isRecord(input)) return error("The workflow must be an object");
  if (typeof input.name !== "string") return error('Workflow "name" must be a string');
  if (!Array.isArray(input.nodes) || !Array.isArray(input.edges)) {
    return error('Workflow "nodes" and "edges" must be arrays');
  }

  const nodes = input.nodes.map(parseNode);
  if (nodes.some((node) => node === undefined)) return error("Every node must have valid fields");
  const edges = input.edges.map(parseEdge);
  if (edges.some((edge) => edge === undefined)) return error("Every edge must have valid fields");

  const nodeIds = new Set(nodes.map((node) => node?.id));
  if (nodeIds.size !== nodes.length) return error("Node IDs must be unique");
  if (edges.some((edge) => !nodeIds.has(edge?.source) || !nodeIds.has(edge?.target))) {
    return error("Every edge must reference existing nodes");
  }

  // SAFETY: undefined entries were rejected above, so both arrays contain only parsed values.
  return {
    _tag: "ok",
    value: {
      name: input.name,
      nodes: nodes as Array<WorkflowNode>,
      edges: edges as Array<WorkflowEdge>,
    },
  };
}

/** Serialize a workflow document into editable JSONC. */
export function serializeWorkflowDocument(document: WorkflowDocument): string {
  const value = {
    name: document.name,
    nodes: document.nodes.map(({ id, position, data }) => ({ id, type: "step", position, data })),
    edges: document.edges.map(({ id, source, target }) => ({ id, source, target })),
  };
  return `// This JSONC document is the source of truth for the canvas.\n${JSON.stringify(value, null, 2)}\n`;
}

/** Initial JSONC shown when opening the builder. */
export const INITIAL_WORKFLOW_SOURCE = `// This JSONC document is the source of truth for the canvas.
{
  "name": "Untitled workflow",
  "nodes": [
    {
      "id": "trigger-1",
      "type": "step",
      "position": { "x": 80, "y": 180 },
      "data": {
        "label": "Workflow started",
        "kind": "trigger",
        "description": "The entry point"
      }
    },
    {
      "id": "action-1",
      "type": "step",
      "position": { "x": 380, "y": 180 },
      "data": {
        "label": "Run a step",
        "kind": "action",
        "description": "Add your first operation"
      }
    }
  ],
  "edges": [
    { "id": "trigger-1-action-1", "source": "trigger-1", "target": "action-1" }
  ]
}
`;
