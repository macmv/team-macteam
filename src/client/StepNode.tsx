import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import type { WorkflowNode } from "../shared/workflow-document.ts";

const NODE_MARKS = { trigger: "!", input: "↳", connector: "◇", decider: "?", output: "↗" } as const;

type FlowNodeData = Record<string, unknown> & {
  readonly label: string;
  readonly description?: string;
  readonly workflowNode: WorkflowNode;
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
      ...(node.type === "connector" || node.type === "decider"
        ? {}
        : { description: node.data.description }),
      workflowNode: node,
    },
  };
}

/** Project a moved React Flow node back into the persisted workflow contract. */
export function fromFlowNode(node: FlowNode): WorkflowNode {
  const original = node.data.workflowNode;
  switch (original.type) {
    case "trigger":
      return { ...original, position: node.position };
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
    case "trigger":
      return node.data.trigger.type;
    case "input":
      return node.data.input.type;
    case "connector":
      return node.data.model;
    case "decider":
      return node.data.model;
    case "output":
      return node.data.output.type;
  }
}

/** Render a monochrome workflow node on the canvas. */
export function StepNode({ data, selected, type }: NodeProps<FlowNode>) {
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
      <Handle type="source" position={Position.Bottom} />
    </article>
  );
}
