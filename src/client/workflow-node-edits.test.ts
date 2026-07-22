import { describe, expect, it } from "vitest";
import type { ConnectorNode, OutputNode, TriggerNode } from "../shared/workflow-schema.ts";
import { updateWorkflowNodeDetail, updateWorkflowNodeText } from "../shared/workflow-document.ts";

function siteOutputNode(): OutputNode {
  return {
    id: "site",
    type: "output",
    position: { x: 0, y: 0 },
    data: {
      label: "Site",
      description: "",
      output: {
        type: "site",
        projectName: "workflow-site",
        files: [{ path: "index.html", content: "<main></main>" }],
        runtime: "sandbox",
        database: "durable-object",
        bindings: [],
      },
    },
  };
}

describe("updateWorkflowNodeDetail", () => {
  it("changes a connector type", () => {
    const node: ConnectorNode = {
      id: "connector",
      type: "connector",
      position: { x: 0, y: 0 },
      data: {
        label: "AI",
        connectorType: "ai-transform",
        model: "model",
        prompt: "Do it.",
        bindings: [],
      },
    };

    const updated = updateWorkflowNodeDetail(node, "connectorType", "query-logs");

    expect(updated).toMatchObject({ data: { connectorType: "query-logs" } });
  });

  it("updates a generated site's runtime", () => {
    const updated = updateWorkflowNodeDetail(siteOutputNode(), "runtime", "container");

    expect(updated).toMatchObject({ data: { output: { runtime: "container" } } });
  });

  it("updates a generated site's database", () => {
    const updated = updateWorkflowNodeDetail(siteOutputNode(), "database", "d1");

    expect(updated).toMatchObject({ data: { output: { database: "d1" } } });
  });

  it("updates a generated site's project name", () => {
    const updated = updateWorkflowNodeDetail(siteOutputNode(), "projectName", "status-page");

    expect(updated).toMatchObject({ data: { output: { projectName: "status-page" } } });
  });

  it("ignores runtime and database values outside the allowed literals", () => {
    const node = siteOutputNode();

    expect(updateWorkflowNodeDetail(node, "runtime", "invalid")).toBe(node);
    expect(updateWorkflowNodeDetail(node, "database", "postgres")).toBe(node);
  });

  it("splits email recipients on commas and trims blanks", () => {
    const node: OutputNode = {
      id: "email",
      type: "output",
      position: { x: 0, y: 0 },
      data: {
        label: "Email",
        description: "",
        output: { type: "emails", recipients: ["team@example.com"], subject: "Update" },
      },
    };

    const updated = updateWorkflowNodeDetail(node, "recipients", "a@x.com, b@x.com ,, c@x.com");

    expect(updated).toMatchObject({
      data: { output: { recipients: ["a@x.com", "b@x.com", "c@x.com"] } },
    });
  });

  it("replaces a default output label when the output type changes", () => {
    const node: OutputNode = {
      id: "markdown",
      type: "output",
      position: { x: 0, y: 0 },
      data: {
        label: "Markdown output",
        description: "",
        output: { type: "text", format: "markdown" },
      },
    };

    const updated = updateWorkflowNodeDetail(node, "outputType", "emails");

    expect(updated).toMatchObject({ data: { label: "Send Email", output: { type: "emails" } } });
  });

  it("preserves a custom output label when the output type changes", () => {
    const node: OutputNode = {
      id: "custom",
      type: "output",
      position: { x: 0, y: 0 },
      data: {
        label: "Weekly status",
        description: "",
        output: { type: "text", format: "markdown" },
      },
    };

    const updated = updateWorkflowNodeDetail(node, "outputType", "emails");

    expect(updated).toMatchObject({ data: { label: "Weekly status", output: { type: "emails" } } });
  });

  it("switches a trigger to a scheduled configuration", () => {
    const node: TriggerNode = {
      id: "trigger",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { label: "Trigger", description: "", trigger: { type: "manual", payload: "{}" } },
    };

    const updated = updateWorkflowNodeDetail(node, "triggerType", "scheduled");

    expect(updated).toMatchObject({ data: { trigger: { type: "scheduled", cron: "0 9 * * 1" } } });
  });
});

describe("updateWorkflowNodeText", () => {
  it("renames a connector node using its label", () => {
    const updated = updateWorkflowNodeText(
      {
        id: "ai",
        type: "connector",
        position: { x: 0, y: 0 },
        data: {
          label: "AI",
          connectorType: "ai-transform",
          model: "model",
          prompt: "Do it.",
          bindings: [],
        },
      },
      "label",
      "Summarize",
    );

    expect(updated).toMatchObject({ data: { label: "Summarize" } });
  });
});
