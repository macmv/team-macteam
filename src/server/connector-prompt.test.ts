import { describe, expect, it } from "vitest";
import type { ConnectorNode, OutputNode, WorkflowDocument } from "../shared/workflow-schema.ts";
import { buildConnectorPrompt } from "./connector-prompt.ts";
import { SITE_AUTHORING_PROMPT } from "./site-authoring-prompt.ts";

const connector: ConnectorNode = {
  id: "generate",
  type: "connector",
  position: { x: 0, y: 0 },
  data: {
    label: "Generate",
    connectorType: "ai-transform",
    model: "model",
    prompt: "Build a dashboard.",
    bindings: [],
  },
};

function documentWithOutput(output: OutputNode): WorkflowDocument {
  return {
    schemaVersion: 1,
    name: "Prompt test",
    nodes: [connector, output],
    edges: [{ id: "generate-output", source: connector.id, target: output.id }],
  };
}

describe("connector prompt", () => {
  it("adds site-authoring instructions when the connector targets a site output", () => {
    const document = documentWithOutput({
      id: "site",
      type: "output",
      position: { x: 100, y: 0 },
      data: {
        label: "Site",
        description: "",
        output: {
          type: "site",
          projectName: "dashboard",
          files: [],
          runtime: "sandbox",
          database: "durable-object",
          bindings: [],
        },
      },
    });

    expect(buildConnectorPrompt(document, connector)).toBe(
      `Build a dashboard.\n\n${SITE_AUTHORING_PROMPT}`,
    );
  });

  it("leaves the prompt unchanged for other output types", () => {
    const document = documentWithOutput({
      id: "report",
      type: "output",
      position: { x: 100, y: 0 },
      data: { label: "Report", description: "", output: { type: "text", format: "markdown" } },
    });

    expect(buildConnectorPrompt(document, connector)).toBe("Build a dashboard.");
  });
});
