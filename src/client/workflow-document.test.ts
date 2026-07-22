import { describe, expect, it } from "vitest";
import {
  INITIAL_WORKFLOW_SOURCE,
  parseWorkflowDocument,
  serializeWorkflowDocument,
} from "./workflow-document.ts";

describe("workflow document", () => {
  it("parses JSONC with comments and trailing commas", () => {
    const result = parseWorkflowDocument(
      INITIAL_WORKFLOW_SOURCE.replace('"edges": [', '"edges": [// links\n'),
    );

    expect(result._tag).toBe("ok");
  });

  it("rejects edges that point to missing nodes", () => {
    const result = parseWorkflowDocument(`{
      "name": "Broken",
      "nodes": [],
      "edges": [{ "id": "edge", "source": "missing", "target": "missing" }]
    }`);

    expect(result._tag).toBe("error");
  });

  it("round trips a parsed workflow", () => {
    const parsed = parseWorkflowDocument(INITIAL_WORKFLOW_SOURCE);
    if (parsed._tag === "error") throw parsed.error;

    const roundTrip = parseWorkflowDocument(serializeWorkflowDocument(parsed.value));

    expect(roundTrip).toEqual(parsed);
  });
});
