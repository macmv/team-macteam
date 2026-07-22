import { Result } from "effect";
import { describe, expect, it } from "vitest";
import {
  INITIAL_WORKFLOW_SOURCE,
  layoutWorkflowAsTree,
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
    {
      type: "site",
      projectName: "weekly-report",
      files: [
        { path: "index.html", content: '<main id="app"></main>' },
        { path: "styles.css", content: "main { display: grid; }" },
        { path: "src/main.ts", content: "document.querySelector('#app')!.textContent = 'Hi';" },
      ],
      runtime: "sandbox",
      database: "durable-object",
      bindings: [],
    },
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

  it("rejects a site without its source files", () => {
    const result = parseWorkflowDocument(
      workflowWithNode({
        id: "output",
        type: "output",
        position: { x: 0, y: 0 },
        data: {
          label: "Site",
          description: "",
          output: {
            type: "site",
            projectName: "weekly-report",
            runtime: "sandbox",
            database: "durable-object",
            bindings: [],
          },
        },
      }),
    );

    expect(Result.isFailure(result)).toBe(true);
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

  it.each([
    { type: "manual", payload: "{}" },
    { type: "scheduled", cron: "0 9 * * 1", payload: "{}" },
    { type: "reactive", event: "issue.updated", payload: "{}" },
  ])("accepts the $type trigger configuration", (trigger) => {
    const result = parseWorkflowDocument(
      workflowWithNode({
        id: "trigger",
        type: "trigger",
        position: { x: 0, y: 0 },
        data: { label: "Trigger", description: "", trigger },
      }),
    );

    expect(Result.isSuccess(result)).toBe(true);
  });

  it("backfills an empty description for legacy decider nodes", () => {
    const result = parseWorkflowDocument(
      workflowWithNode({
        id: "decide",
        type: "decider",
        position: { x: 0, y: 0 },
        data: { label: "Decide", model: "@cf/test/model", prompt: "Pick a path." },
      }),
    );
    if (Result.isFailure(result)) throw result.failure;

    expect(result.success.nodes[0]).toMatchObject({ type: "decider", data: { description: "" } });
  });

  it("round trips a parsed workflow", () => {
    const parsed = parseWorkflowDocument(INITIAL_WORKFLOW_SOURCE);
    if (Result.isFailure(parsed)) throw parsed.failure;

    const roundTrip = parseWorkflowDocument(serializeWorkflowDocument(parsed.success));

    expect(roundTrip).toEqual(parsed);
  });

  it("lays generated workflows out as a spaced top-down tree", () => {
    const parsed = parseWorkflowDocument(INITIAL_WORKFLOW_SOURCE);
    if (Result.isFailure(parsed)) throw parsed.failure;

    const laidOut = layoutWorkflowAsTree(parsed.success);
    const positions = Object.fromEntries(laidOut.nodes.map(({ id, position }) => [id, position]));

    expect(positions["input-jira"]?.y).toBeLessThan(positions["connector-decide"]?.y ?? 0);
    expect(positions["output-email"]?.y).toBe(positions["connector-kimi"]?.y);
    expect(positions["output-email"]?.x).not.toBe(positions["connector-kimi"]?.x);
    expect(new Set(laidOut.nodes.map(({ position }) => `${position.x},${position.y}`)).size).toBe(
      laidOut.nodes.length,
    );
  });

  it("starts with a Jira triage cycle", () => {
    const parsed = parseWorkflowDocument(INITIAL_WORKFLOW_SOURCE);
    if (Result.isFailure(parsed)) throw parsed.failure;

    expect(parsed.success.edges).toContainEqual({
      id: "logs-decide",
      source: "output-logs",
      target: "connector-decide",
    });
    expect(parsed.success.nodes.find(({ id }) => id === "connector-kimi")).toMatchObject({
      data: { prompt: "Return a JSON object with a non-empty query field and no other text." },
    });
    expect(parsed.success.nodes.find(({ id }) => id === "connector-decide")).toMatchObject({
      data: { model: "@cf/zai-org/glm-4.7-flash" },
    });
  });
});
