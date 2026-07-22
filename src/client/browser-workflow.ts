import { Effect, Schema } from "effect";
import { WorkflowSourceResponse } from "../shared/workflow-schema.ts";

/** A failure while loading or saving the browser's workflow. */
export class BrowserWorkflowError extends Schema.TaggedErrorClass<BrowserWorkflowError>()(
  "BrowserWorkflowError",
  { operation: Schema.Literals(["load", "save"]), reason: Schema.String },
) {}

function browserWorkflowError(operation: "load" | "save", reason: string): BrowserWorkflowError {
  return new BrowserWorkflowError({ operation, reason });
}

/** Load the JSONC source stored for the current browser. */
export const loadBrowserWorkflow = Effect.fn("BrowserWorkflow.load")(function* () {
  const response = yield* Effect.tryPromise({
    try: () => fetch("/api/browser-session"),
    catch: () => browserWorkflowError("load", "The browser session could not be reached"),
  });
  if (!response.ok) {
    return yield* Effect.fail(
      browserWorkflowError("load", `The browser session returned HTTP ${response.status}`),
    );
  }
  const body = yield* Effect.tryPromise({
    try: () => response.json(),
    catch: () => browserWorkflowError("load", "The browser session returned invalid JSON"),
  });
  return yield* Schema.decodeUnknownEffect(WorkflowSourceResponse)(body).pipe(
    Effect.mapError(() => browserWorkflowError("load", "The browser session response was invalid")),
    Effect.map(({ source }) => source ?? undefined),
  );
});

/** Save JSONC source for the current browser. */
export const saveBrowserWorkflow = Effect.fn("BrowserWorkflow.save")(function* (source: string) {
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch("/api/browser-session", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source }),
      }),
    catch: () => browserWorkflowError("save", "The browser session could not be reached"),
  });
  if (!response.ok) {
    return yield* Effect.fail(
      browserWorkflowError("save", `The browser session returned HTTP ${response.status}`),
    );
  }
});
