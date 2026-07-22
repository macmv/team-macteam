import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "./worker.ts";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type WorkflowRequest = { readonly browserSessionId: string; readonly payload: JsonValue };

/** Execute a POSTed payload as a durable Cloudflare Workflow. */
export class WorkflowRunner extends WorkflowEntrypoint<Env, WorkflowRequest> {
  override async run(event: WorkflowEvent<WorkflowRequest>, step: WorkflowStep): Promise<unknown> {
    const result = await step.do("process request", async () => ({
      browserSessionId: event.payload.browserSessionId,
      payloadJson: JSON.stringify(event.payload.payload),
      processedAt: new Date().toISOString(),
    }));

    return { ...result, payload: JSON.parse(result.payloadJson) };
  }
}
