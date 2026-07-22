import { Result } from "effect";
import { describe, expect, it } from "vitest";
import {
  INITIAL_WORKFLOW_SOURCE,
  parseWorkflowDocument,
  serializeWorkflowDocument,
} from "../shared/workflow-document.ts";

function workflowWithNode(node: unknown): string {
  return JSON.stringify({ schemaVersion: 1, name: "Schema test", nodes: [node], edges: [] });
}

describe("workflow document", () => {
  it("parses JSONC with comments and trailing commas", () => {
    const result = parseWorkflowDocument(
      INITIAL_WORKFLOW_SOURCE.replace('"edges": [', '"edges": [// links\n'),
    );

    expect(Result.isSuccess(result)).toBe(true);
  });

  it("rejects edges that point to missing nodes", () => {
    const result = parseWorkflowDocument(`{
      "schemaVersion": 1,
      "name": "Broken",
      "nodes": [],
      "edges": [{ "id": "edge", "source": "missing", "target": "missing" }]
    }`);

    expect(Result.isFailure(result)).toBe(true);
  });

  it.each([
    { type: "text", format: "markdown" },
    { type: "csv", delimiter: ",", includeHeaders: true },
    { type: "emails", recipients: ["team@example.com"], subject: "Weekly report" },
    { type: "site", projectName: "weekly-report", bindings: [] },
  ])("accepts the $type output configuration", (output) => {
    const result = parseWorkflowDocument(
      workflowWithNode({
        id: "output",
        type: "output",
        position: { x: 0, y: 0 },
        data: { label: "Output", description: "", output },
      }),
    );

    expect(Result.isSuccess(result)).toBe(true);
  });

  it.each([
    { type: "jira", url: "https://jira.example.com", jql: "project = TEAM" },
    {
      type: "workers-observability",
      url: "https://api.cloudflare.com/client/v4",
      accountId: "account-id",
      query: "events | limit 100",
    },
  ])("accepts the $type input configuration", (input) => {
    const result = parseWorkflowDocument(
      workflowWithNode({
        id: "input",
        type: "input",
        position: { x: 0, y: 0 },
        data: { label: "Input", description: "", input },
      }),
    );

    expect(Result.isSuccess(result)).toBe(true);
  });

  it("round trips a parsed workflow", () => {
    const parsed = parseWorkflowDocument(INITIAL_WORKFLOW_SOURCE);
    if (Result.isFailure(parsed)) throw parsed.failure;

    const roundTrip = parseWorkflowDocument(serializeWorkflowDocument(parsed.success));

    expect(roundTrip).toEqual(parsed);
  });
});
