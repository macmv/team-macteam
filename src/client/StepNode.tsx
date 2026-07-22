import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { WorkflowNode } from "./workflow-document.ts";

const KIND_MARKS = { trigger: "▶", action: "□", decision: "◇", delay: "◷" } as const;

/** Render a monochrome workflow step on the canvas. */
export function StepNode({ data, selected }: NodeProps<WorkflowNode>) {
  return (
    <article className={`step-node${selected ? " is-selected" : ""}`}>
      <Handle type="target" position={Position.Left} />
      <span className="step-node__mark" aria-hidden="true">
        {KIND_MARKS[data.kind]}
      </span>
      <span className="step-node__body">
        <small>{data.kind}</small>
        <strong>{data.label}</strong>
        <span>{data.description}</span>
      </span>
      <Handle type="source" position={Position.Right} />
    </article>
  );
}
