import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import type { WorkflowNode } from "../shared/workflow-document.ts";

const NODE_MARKS = { input: "↳", connector: "◇", decider: "?", output: "↗" } as const;

type FlowNodeData = Record<string, unknown> & {
  readonly label: string;
  readonly description?: string;
  readonly workflowNode: WorkflowNode;
  readonly onStartConnectionPicking?: (nodeId: string) => void;
};

/** React Flow's presentation of a schema-validated workflow node. */
export type FlowNode = Node<FlowNodeData, WorkflowNode["type"]>;

/** Project a persisted workflow node into React Flow's node contract. */
export function toFlowNode(node: WorkflowNode): FlowNode {
  return {
    id: node.id,
    type: node.type,
    position: node.position,
    data: {
      label: node.data.label,
      ...(node.type === "connector"
        ? "prompt" in node.data
          ? { description: node.data.prompt }
          : {}
        : { description: node.data.description }),
      workflowNode: node,
    },
  };
}

/** Project a moved React Flow node back into the persisted workflow contract. */
export function fromFlowNode(node: FlowNode): WorkflowNode {
  const original = node.data.workflowNode;
  switch (original.type) {
    case "input":
      return { ...original, position: node.position };
    case "connector":
      return { ...original, position: node.position };
    case "decider":
      return { ...original, position: node.position };
    case "output":
      return { ...original, position: node.position };
  }
}

function nodeDetail(node: WorkflowNode): string {
  switch (node.type) {
    case "input":
      return node.data.input.type;
    case "connector":
      return node.data.connectorType === "ai-transform" ? node.data.model : "query-logs";
    case "decider":
      return node.data.model;
    case "output":
      return node.data.output.type;
  }
}

function modelProviderIcon(node: WorkflowNode): string | undefined {
  if (node.type === "input" && node.data.input.type === "jira") return "/assets/jira.ico";
  if (node.type === "input") return "/assets/globe.svg";
  if (node.type !== "connector" && node.type !== "decider") return undefined;
  if (node.type === "connector" && node.data.connectorType === "query-logs") {
    return "/assets/datadog.ico";
  }
  if (!("model" in node.data)) return undefined;
  if (node.data.model.includes("meta/")) return "/assets/meta.ico";
  if (node.data.model.includes("mistral")) return "/assets/mistral.ico";
  return "/assets/cloudflare.ico";
}

/** Render a monochrome workflow node on the canvas. */
export function StepNode({ data, id, selected, type }: NodeProps<FlowNode>) {
  const providerIcon = modelProviderIcon(data.workflowNode);
  return (
    <article className={`step-node${selected ? " is-selected" : ""}`}>
      <Handle type="target" position={Position.Top} />
      <span className="step-node__mark" aria-hidden="true">
        {NODE_MARKS[type]}
      </span>
      <span className="step-node__body">
        <small>
          {type} · {nodeDetail(data.workflowNode)}
        </small>
        <strong>{data.label}</strong>
        {data.description !== undefined && <span>{data.description}</span>}
      </span>
      {providerIcon !== undefined && (
        <img aria-hidden="true" className="step-node__provider" src={providerIcon} />
      )}
      <button
        className="step-node__add nodrag nopan"
        type="button"
        aria-label={`Connect ${data.label} to another block`}
        title="Connect to another block"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          data.onStartConnectionPicking?.(id);
        }}
      >
        <span aria-hidden="true">+</span>
      </button>
      <Handle type="source" position={Position.Bottom} />
    </article>
  );
}
