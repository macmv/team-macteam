import { Schema } from "effect";

/** Connector model value that delegates selection to AI Gateway's automatic dynamic route. */
export const AI_GATEWAY_AUTO_MODEL = "dynamic/auto";

/** A named value supplied to a Connector by another node. */
export const ConnectorBinding = Schema.Struct({
  name: Schema.NonEmptyString,
  sourceNodeId: Schema.NonEmptyString,
  selector: Schema.String,
});
/** A named value supplied to a Connector by another node. */
export type ConnectorBinding = typeof ConnectorBinding.Type;

/** The operation performed by a Connector node. */
export const ConnectorType = Schema.Literals(["ai-transform", "query-logs"]);
/** The operation performed by a Connector node. */
export type ConnectorType = typeof ConnectorType.Type;

/** A binding exposed to a generated site. */
export const SiteBinding = Schema.Struct({
  name: Schema.NonEmptyString,
  sourceNodeId: Schema.NonEmptyString,
});
/** A binding exposed to a generated site. */
export type SiteBinding = typeof SiteBinding.Type;

/** Legacy-compatible configuration for the built-in issue demo. */
export const JiraInput = Schema.Struct({
  type: Schema.tag("jira"),
  url: Schema.URLFromString,
  jql: Schema.NonEmptyString,
});
/** Legacy-compatible configuration for the built-in issue demo. */
export type JiraInput = typeof JiraInput.Type;

/** Configuration for querying Workers Observability. */
export const WorkersObservabilityInput = Schema.Struct({
  type: Schema.tag("workers-observability"),
  url: Schema.URLFromString,
  accountId: Schema.NonEmptyString,
  query: Schema.NonEmptyString,
});
/** Configuration for querying Workers Observability. */
export type WorkersObservabilityInput = typeof WorkersObservabilityInput.Type;

/** Supported workflow input configurations. */
export const InputConfiguration = Schema.Union([JiraInput, WorkersObservabilityInput]).pipe(
  Schema.toTaggedUnion("type"),
);
/** Supported workflow input configurations. */
export type InputConfiguration = typeof InputConfiguration.Type;

/** Markdown text output configuration. */
export const TextOutput = Schema.Struct({
  type: Schema.tag("text"),
  format: Schema.Literal("markdown"),
});
/** Markdown text output configuration. */
export type TextOutput = typeof TextOutput.Type;

/** CSV output configuration. */
export const CsvOutput = Schema.Struct({
  type: Schema.tag("csv"),
  delimiter: Schema.NonEmptyString,
  includeHeaders: Schema.Boolean,
});
/** CSV output configuration. */
export type CsvOutput = typeof CsvOutput.Type;

/** Email output configuration. */
export const EmailsOutput = Schema.Struct({
  type: Schema.tag("emails"),
  recipients: Schema.Array(Schema.NonEmptyString),
  subject: Schema.NonEmptyString,
});
/** Email output configuration. */
export type EmailsOutput = typeof EmailsOutput.Type;

/** Generated site output configuration. */
export const SiteFile = Schema.Struct({ path: Schema.NonEmptyString, content: Schema.String });
/** A source file stored in the generated site's Artifacts repository. */
export type SiteFile = typeof SiteFile.Type;

/** Generated site output configuration. */
export const SiteOutput = Schema.Struct({
  type: Schema.tag("site"),
  projectName: Schema.NonEmptyString,
  files: Schema.Array(SiteFile),
  runtime: Schema.Literals(["sandbox", "container"]),
  database: Schema.Literals(["durable-object", "d1"]),
  bindings: Schema.Array(SiteBinding),
});
/** Generated site output configuration. */
export type SiteOutput = typeof SiteOutput.Type;

/** Supported workflow output configurations. */
export const OutputConfiguration = Schema.Union([
  TextOutput,
  CsvOutput,
  EmailsOutput,
  SiteOutput,
]).pipe(Schema.toTaggedUnion("type"));
/** Supported workflow output configurations. */
export type OutputConfiguration = typeof OutputConfiguration.Type;

/** Canvas coordinates persisted with a workflow node. */
export const NodePosition = Schema.Struct({ x: Schema.Number, y: Schema.Number });
/** Canvas coordinates persisted with a workflow node. */
export type NodePosition = typeof NodePosition.Type;

/** A manual trigger started on demand. */
export const ManualTrigger = Schema.Struct({ type: Schema.tag("manual"), payload: Schema.String });
/** A manual trigger started on demand. */
export type ManualTrigger = typeof ManualTrigger.Type;

/** A trigger started according to a cron schedule. */
export const ScheduledTrigger = Schema.Struct({
  type: Schema.tag("scheduled"),
  cron: Schema.NonEmptyString,
  payload: Schema.String,
});
/** A trigger started according to a cron schedule. */
export type ScheduledTrigger = typeof ScheduledTrigger.Type;

/** A trigger started when a named event occurs. */
export const ReactiveTrigger = Schema.Struct({
  type: Schema.tag("reactive"),
  event: Schema.NonEmptyString,
  payload: Schema.String,
});
/** A trigger started when a named event occurs. */
export type ReactiveTrigger = typeof ReactiveTrigger.Type;

/** Supported workflow trigger configurations. */
export const TriggerConfiguration = Schema.Union([
  ManualTrigger,
  ScheduledTrigger,
  ReactiveTrigger,
]).pipe(Schema.toTaggedUnion("type"));
/** Supported workflow trigger configurations. */
export type TriggerConfiguration = typeof TriggerConfiguration.Type;

/** A workflow trigger node. */
export const TriggerNode = Schema.Struct({
  id: Schema.NonEmptyString,
  type: Schema.tag("trigger"),
  position: NodePosition,
  data: Schema.Struct({
    label: Schema.NonEmptyString,
    description: Schema.String,
    trigger: TriggerConfiguration,
  }),
});
/** A workflow trigger node. */
export type TriggerNode = typeof TriggerNode.Type;

/** A workflow input node. */
export const InputNode = Schema.Struct({
  id: Schema.NonEmptyString,
  type: Schema.tag("input"),
  position: NodePosition,
  data: Schema.Struct({
    label: Schema.NonEmptyString,
    description: Schema.String,
    input: InputConfiguration,
  }),
});
/** A workflow input node. */
export type InputNode = typeof InputNode.Type;

/** An AI transformation node. */
export const ConnectorNode = Schema.Struct({
  id: Schema.NonEmptyString,
  type: Schema.tag("connector"),
  position: NodePosition,
  data: Schema.Union([
    Schema.Struct({
      label: Schema.NonEmptyString,
      connectorType: Schema.tag("ai-transform"),
      model: Schema.NonEmptyString,
      prompt: Schema.NonEmptyString,
      bindings: Schema.Array(ConnectorBinding),
    }),
    Schema.Struct({
      label: Schema.NonEmptyString,
      connectorType: Schema.tag("query-logs"),
      bindings: Schema.Array(ConnectorBinding),
    }),
  ]).pipe(Schema.toTaggedUnion("connectorType")),
});
/** An AI transformation node. */
export type ConnectorNode = typeof ConnectorNode.Type;

/** An AI control-flow node that chooses exactly one outgoing node to run next. */
export const DeciderNode = Schema.Struct({
  id: Schema.NonEmptyString,
  type: Schema.tag("decider"),
  position: NodePosition,
  data: Schema.Struct({
    label: Schema.NonEmptyString,
    description: Schema.String,
    model: Schema.NonEmptyString,
    prompt: Schema.NonEmptyString,
  }),
});
/** An AI control-flow node that chooses exactly one outgoing node to run next. */
export type DeciderNode = typeof DeciderNode.Type;

/** A workflow output node. */
export const OutputNode = Schema.Struct({
  id: Schema.NonEmptyString,
  type: Schema.tag("output"),
  position: NodePosition,
  data: Schema.Struct({
    label: Schema.NonEmptyString,
    description: Schema.String,
    output: OutputConfiguration,
  }),
});
/** A workflow output node. */
export type OutputNode = typeof OutputNode.Type;

/** Any node accepted by the workflow document. */
export const WorkflowNode = Schema.Union([
  TriggerNode,
  InputNode,
  ConnectorNode,
  DeciderNode,
  OutputNode,
]).pipe(Schema.toTaggedUnion("type"));
/** Any node accepted by the workflow document. */
export type WorkflowNode = typeof WorkflowNode.Type;

/** A directed connection between workflow nodes. */
export const WorkflowEdge = Schema.Struct({
  id: Schema.NonEmptyString,
  source: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
});
/** A directed connection between workflow nodes. */
export type WorkflowEdge = typeof WorkflowEdge.Type;

/** Versioned JSONC workflow document persisted for a browser. */
export const WorkflowDocument = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  name: Schema.NonEmptyString,
  nodes: Schema.Array(WorkflowNode),
  edges: Schema.Array(WorkflowEdge),
});
/** Versioned JSONC workflow document persisted for a browser. */
export type WorkflowDocument = typeof WorkflowDocument.Type;

/** Request body used to persist a browser's JSONC source. */
export const SaveWorkflowSourceRequest = Schema.Struct({ source: Schema.String });
/** Request body used to persist a browser's JSONC source. */
export type SaveWorkflowSourceRequest = typeof SaveWorkflowSourceRequest.Type;

/** Response containing the JSONC source persisted for a browser. */
export const WorkflowSourceResponse = Schema.Struct({ source: Schema.NullOr(Schema.String) });
/** Response containing the JSONC source persisted for a browser. */
export type WorkflowSourceResponse = typeof WorkflowSourceResponse.Type;

/** One persisted CascadeAI conversation message. */
export const AssistantChatMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  content: Schema.String,
});
/** Browser-scoped CascadeAI history, separated by assistant mode. */
export const AssistantConversationHistory = Schema.Struct({
  workflow: Schema.Array(AssistantChatMessage),
  text: Schema.Array(AssistantChatMessage),
});
