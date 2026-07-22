import type { ConnectorNode, WorkflowDocument } from "../shared/workflow-schema.ts";
import { SITE_AUTHORING_PROMPT } from "./site-authoring-prompt.ts";

/** Build the model prompt for a connector from its prompt and directly connected outputs. */
export function buildConnectorPrompt(document: WorkflowDocument, connector: ConnectorNode): string {
  if (connector.data.connectorType !== "ai-transform") return "";
  const targetsSite = document.edges.some((edge) => {
    if (edge.source !== connector.id) return false;
    const target = document.nodes.find((node) => node.id === edge.target);
    return target?.type === "output" && target.data.output.type === "site";
  });

  return targetsSite
    ? `${connector.data.prompt}\n\n${SITE_AUTHORING_PROMPT}`
    : connector.data.prompt;
}
