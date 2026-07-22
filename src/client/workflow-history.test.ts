import { describe, expect, it } from "vitest";
import {
  workflowHistoryReducer,
  type WorkflowHistory,
  type WorkflowHistoryAction,
} from "./App.tsx";

const INITIAL_HISTORY: WorkflowHistory = {
  past: [],
  present: "initial",
  future: [],
  lastGroup: undefined,
  lastChangeAt: 0,
};

function reduce(
  history: WorkflowHistory,
  ...actions: ReadonlyArray<WorkflowHistoryAction>
): WorkflowHistory {
  return actions.reduce((current, action) => workflowHistoryReducer(current, action), history);
}

describe("workflow history", () => {
  it("undoes and redoes a workflow change", () => {
    const changed = reduce(INITIAL_HISTORY, {
      type: "commit",
      source: "changed",
      group: undefined,
      at: 1,
    });

    const undone = reduce(changed, { type: "undo" });
    expect(undone.present).toBe("initial");
    expect(undone.future).toEqual(["changed"]);

    const redone = reduce(undone, { type: "redo" });
    expect(redone.present).toBe("changed");
  });

  it("coalesces rapid changes from the same interaction", () => {
    const changed = reduce(
      INITIAL_HISTORY,
      { type: "commit", source: "drag-1", group: "move:node", at: 100 },
      { type: "commit", source: "drag-2", group: "move:node", at: 200 },
      { type: "undo" },
    );

    expect(changed.present).toBe("initial");
  });

  it("clears redo history after a new change", () => {
    const changed = reduce(
      INITIAL_HISTORY,
      { type: "commit", source: "first", group: undefined, at: 1 },
      { type: "undo" },
      { type: "commit", source: "replacement", group: undefined, at: 2 },
    );

    expect(changed.future).toEqual([]);
    expect(changed.present).toBe("replacement");
  });
});
