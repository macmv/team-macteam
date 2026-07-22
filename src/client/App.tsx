import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  Panel as ReactFlowPanel,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type EdgeChange,
  type NodeChange,
  type OnNodeDrag,
} from "@xyflow/react";
import { createSmartEdge } from "@tisoap/react-flow-smart-edge";
import { Effect, Result } from "effect";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { loadBrowserWorkflow, saveBrowserWorkflow } from "./browser-workflow.ts";
import { renderSitePreview } from "./site-preview.ts";
import { WorkflowChat } from "./WorkflowChat.tsx";
import { StepNode, toFlowNode, type FlowNode } from "./StepNode.tsx";
import { AI_GATEWAY_AUTO_MODEL } from "../shared/workflow-schema.ts";
import {
  INITIAL_WORKFLOW_SOURCE,
  makeWorkflowNode,
  parseWorkflowDocument,
  serializeWorkflowDocument,
  type WorkflowDocument,
  type WorkflowEdge,
  type WorkflowNode,
} from "../shared/workflow-document.ts";

const PALETTE: ReadonlyArray<{
  readonly type: WorkflowNode["type"];
  readonly label: string;
  readonly mark: string;
  readonly description?: string;
}> = [
  { type: "trigger", label: "Trigger", mark: "!", description: "Start the workflow manually" },
  { type: "input", label: "Input", mark: "↳", description: "Import source data" },
  { type: "connector", label: "AI connector", mark: "◇" },
  { type: "decider", label: "AI decider", mark: "?", description: "Choose the next step" },
  { type: "output", label: "Output", mark: "↗", description: "Publish the result" },
];

const NODE_TYPES = {
  trigger: StepNode,
  input: StepNode,
  connector: StepNode,
  decider: StepNode,
  output: StepNode,
} as const;

const SmartWorkflowEdge = createSmartEdge("smoothstep", {
  floating: true,
  gridRatio: 10,
  nodePadding: 16,
  hops: { borderRadius: 6 },
});
const EDGE_TYPES = { smart: SmartWorkflowEdge } as const;
const DEFAULT_EDGE_OPTIONS = {
  type: "smart",
  markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: "#111111" },
} as const;

const AI_MODELS = [
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-3.1-8b-instruct-fast",
  "@cf/mistralai/mistral-small-3.1-24b-instruct",
] as const;

function isWorkflowNodeType(value: string): value is WorkflowNode["type"] {
  return PALETTE.some(({ type }) => type === value);
}

function updateWorkflowNodeText(
  node: WorkflowNode,
  field: "label" | "description",
  value: string,
): WorkflowNode {
  switch (node.type) {
    case "trigger":
      return { ...node, data: { ...node.data, [field]: value } };
    case "input":
      return { ...node, data: { ...node.data, [field]: value } };
    case "connector":
      return { ...node, data: { ...node.data, label: value } };
    case "decider":
      return { ...node, data: { ...node.data, label: value } };
    case "output":
      return { ...node, data: { ...node.data, [field]: value } };
  }
}

function updateWorkflowNodeDetail(
  node: WorkflowNode,
  field: string,
  value: string | boolean,
): WorkflowNode {
  switch (node.type) {
    case "trigger":
      if (field === "triggerType") {
        const trigger =
          value === "scheduled"
            ? { type: "scheduled" as const, cron: "0 9 * * 1", payload: "{}" }
            : value === "reactive"
              ? { type: "reactive" as const, event: "issue.updated", payload: "{}" }
              : { type: "manual" as const, payload: "{}" };
        return { ...node, data: { ...node.data, trigger } };
      }
      if (field === "payload")
        return {
          ...node,
          data: { ...node.data, trigger: { ...node.data.trigger, payload: String(value) } },
        };
      if (field === "cron" && node.data.trigger.type === "scheduled")
        return {
          ...node,
          data: { ...node.data, trigger: { ...node.data.trigger, cron: String(value) } },
        };
      if (field === "event" && node.data.trigger.type === "reactive")
        return {
          ...node,
          data: { ...node.data, trigger: { ...node.data.trigger, event: String(value) } },
        };
      return node;
    case "input":
      if (field === "inputType") {
        const input =
          value === "jira"
            ? {
                type: "jira" as const,
                url: new URL("https://jira.example.com"),
                jql: "project = TEAM",
              }
            : {
                type: "workers-observability" as const,
                url: new URL("https://api.cloudflare.com/client/v4"),
                accountId: "account-id",
                query: "events | limit 100",
              };
        return { ...node, data: { ...node.data, input } };
      }
      if (node.data.input.type === "jira") {
        if (field === "jql")
          return {
            ...node,
            data: { ...node.data, input: { ...node.data.input, jql: String(value) } },
          };
      } else {
        if (field === "accountId")
          return {
            ...node,
            data: { ...node.data, input: { ...node.data.input, accountId: String(value) } },
          };
        if (field === "query")
          return {
            ...node,
            data: { ...node.data, input: { ...node.data.input, query: String(value) } },
          };
      }
      return node;
    case "connector":
      if (field === "model") return { ...node, data: { ...node.data, model: String(value) } };
      if (field === "prompt") return { ...node, data: { ...node.data, prompt: String(value) } };
      return node;
    case "decider":
      if (field === "model") return { ...node, data: { ...node.data, model: String(value) } };
      if (field === "prompt") return { ...node, data: { ...node.data, prompt: String(value) } };
      return node;
    case "output":
      if (field === "outputType") {
        const output =
          value === "csv"
            ? { type: "csv" as const, delimiter: ",", includeHeaders: true }
            : value === "emails"
              ? {
                  type: "emails" as const,
                  recipients: ["team@example.com"],
                  subject: "Workflow output",
                }
              : value === "site"
                ? {
                    type: "site" as const,
                    projectName: "workflow-site",
                    files: [
                      {
                        path: "index.html",
                        content:
                          '<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><main id="app"></main><script type="module" src="/src/main.ts"></script></body></html>',
                      },
                      { path: "styles.css", content: "body { font-family: sans-serif; }" },
                      {
                        path: "src/main.ts",
                        content: "document.querySelector('#app')!.textContent = 'Generated site';",
                      },
                    ],
                    runtime: "sandbox" as const,
                    database: "durable-object" as const,
                    bindings: [],
                  }
                : { type: "text" as const, format: "markdown" as const };
        return { ...node, data: { ...node.data, output } };
      }
      if (node.data.output.type === "csv") {
        if (field === "delimiter")
          return {
            ...node,
            data: { ...node.data, output: { ...node.data.output, delimiter: String(value) } },
          };
        if (field === "includeHeaders")
          return {
            ...node,
            data: { ...node.data, output: { ...node.data.output, includeHeaders: Boolean(value) } },
          };
      } else if (node.data.output.type === "emails") {
        if (field === "subject")
          return {
            ...node,
            data: { ...node.data, output: { ...node.data.output, subject: String(value) } },
          };
        if (field === "recipients")
          return {
            ...node,
            data: {
              ...node.data,
              output: {
                ...node.data.output,
                recipients: String(value)
                  .split(",")
                  .map((recipient) => recipient.trim())
                  .filter(Boolean),
              },
            },
          };
      } else if (node.data.output.type === "site" && field === "projectName") {
        return {
          ...node,
          data: { ...node.data, output: { ...node.data.output, projectName: String(value) } },
        };
      }
      return node;
  }
}

type WorkflowEditorProps = {
  readonly source: string;
  readonly onSourceChange: (source: string) => void;
  readonly showSource: boolean;
  readonly onShowSourceChange: (showSource: boolean) => void;
  readonly onTrigger: (payload: string) => Promise<void>;
  readonly triggerState: "idle" | "starting" | "started" | "error";
  readonly showAssistant: boolean;
  readonly onShowAssistantChange: (showAssistant: boolean) => void;
};

function WorkflowEditor({
  source,
  onSourceChange,
  showSource,
  onShowSourceChange,
  onTrigger,
  triggerState,
  showAssistant,
  onShowAssistantChange,
}: WorkflowEditorProps) {
  const parsed = useMemo(() => parseWorkflowDocument(source), [source]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const [editingConnections, setEditingConnections] = useState(false);
  const { fitView, screenToFlowPosition } = useReactFlow<FlowNode, WorkflowEdge>();
  const document = Result.isSuccess(parsed) ? parsed.success : undefined;
  const selectedNode = document?.nodes.find(({ id }) => id === selectedNodeId);
  const [flowNodes, setFlowNodes] = useState<Array<FlowNode>>(
    () => document?.nodes.map((node) => toFlowNode(node)) ?? [],
  );

  useEffect(() => {
    setFlowNodes((currentNodes) => {
      if (document === undefined) return [];
      const currentById = new Map(currentNodes.map((node) => [node.id, node]));
      return document.nodes.map((workflowNode) => {
        const projected = toFlowNode(workflowNode);
        const current = currentById.get(projected.id);
        if (current === undefined) return projected;
        return {
          ...current,
          type: projected.type,
          position: projected.position,
          data: projected.data,
        };
      });
    });
  }, [document]);

  const updateDocument = useCallback(
    (nextDocument: WorkflowDocument) => onSourceChange(serializeWorkflowDocument(nextDocument)),
    [onSourceChange],
  );

  const onNodesChange = useCallback(
    (changes: Array<NodeChange<FlowNode>>) => {
      if (document === undefined) return;
      const visualChanges = changes.filter(
        ({ type }) => type === "position" || type === "dimensions" || type === "select",
      );
      if (visualChanges.length > 0) setFlowNodes((nodes) => applyNodeChanges(visualChanges, nodes));
    },
    [document],
  );

  const onNodeDragStop = useCallback<OnNodeDrag<FlowNode>>(
    (_event, movedNode) => {
      if (document === undefined) return;
      updateDocument({
        ...document,
        nodes: document.nodes.map((node) =>
          node.id === movedNode.id ? { ...node, position: movedNode.position } : node,
        ),
      });
    },
    [document, updateDocument],
  );

  const onEdgesChange = useCallback(
    (changes: Array<EdgeChange<WorkflowEdge>>) => {
      if (document === undefined) return;
      const persistedChanges = changes.filter(({ type }) => type === "remove");
      if (persistedChanges.length === 0) return;
      updateDocument({
        ...document,
        edges: applyEdgeChanges(persistedChanges, [...document.edges]),
      });
    },
    [document, updateDocument],
  );

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (document === undefined) return;
      const type = event.dataTransfer.getData("application/workflow-step");
      if (!isWorkflowNodeType(type)) return;
      const id = `${type}-${crypto.randomUUID().slice(0, 8)}`;
      const node = makeWorkflowNode(
        type,
        id,
        screenToFlowPosition({ x: event.clientX, y: event.clientY }),
      );
      updateDocument({ ...document, nodes: [...document.nodes, node] });
      setSelectedNodeId(id);
      setEditingConnections(type !== "trigger");
      onShowSourceChange(false);
    },
    [document, onShowSourceChange, screenToFlowPosition, updateDocument],
  );

  const updateSelectedNode = useCallback(
    (field: string, value: string | boolean) => {
      if (document === undefined || selectedNode === undefined) return;
      updateDocument({
        ...document,
        nodes: document.nodes.map((node) =>
          node.id === selectedNode.id
            ? field === "label" || field === "description"
              ? updateWorkflowNodeText(node, field, String(value))
              : updateWorkflowNodeDetail(node, field, value)
            : node,
        ),
      });
    },
    [document, selectedNode, updateDocument],
  );

  const deleteSelectedNode = useCallback(() => {
    if (document === undefined || selectedNode === undefined) return;
    updateDocument({
      ...document,
      nodes: document.nodes.filter(({ id }) => id !== selectedNode.id),
      edges: document.edges.filter(
        (edge) => edge.source !== selectedNode.id && edge.target !== selectedNode.id,
      ),
    });
    setSelectedNodeId(undefined);
  }, [document, selectedNode, updateDocument]);

  const toggleIncomingConnection = useCallback(
    (upstreamNodeId: string) => {
      if (document === undefined || selectedNode === undefined) return;
      const existing = document.edges.find(
        (edge) => edge.source === upstreamNodeId && edge.target === selectedNode.id,
      );
      const edges =
        existing === undefined
          ? addEdge(
              {
                source: upstreamNodeId,
                target: selectedNode.id,
                sourceHandle: null,
                targetHandle: null,
              },
              [...document.edges],
            )
          : document.edges.filter(({ id }) => id !== existing.id);
      updateDocument({ ...document, edges });
    },
    [document, selectedNode, updateDocument],
  );

  return (
    <div className="builder">
      <aside className="palette panel">
        <div className="panel__heading">
          <span>01</span>
          <h2>Steps</h2>
        </div>
        <p className="panel__hint">Drag a step onto the canvas.</p>
        <div className="palette__items">
          {PALETTE.map((item) => (
            <button
              className="palette-item"
              draggable
              key={item.type}
              onDragStart={(event) => {
                event.dataTransfer.setData("application/workflow-step", item.type);
                event.dataTransfer.effectAllowed = "move";
              }}
              type="button"
            >
              <span aria-hidden="true">{item.mark}</span>
              <span>
                <strong>{item.label}</strong>
                {item.description !== undefined && <small>{item.description}</small>}
              </span>
            </button>
          ))}
        </div>
      </aside>

      <section className="canvas" aria-label="Workflow canvas">
        {document === undefined ? (
          <div className="canvas-error">
            <strong>Canvas paused</strong>
            <span>Fix the JSONC source to continue editing visually.</span>
          </div>
        ) : (
          <ReactFlow<FlowNode, WorkflowEdge>
            nodes={flowNodes}
            edges={[...document.edges]}
            nodeTypes={NODE_TYPES}
            deleteKeyCode={null}
            edgeTypes={EDGE_TYPES}
            defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
            onNodesChange={onNodesChange}
            onNodeDragStop={onNodeDragStop}
            onEdgesChange={onEdgesChange}
            onDrop={onDrop}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }}
            onNodeClick={(_event, node) => {
              setSelectedNodeId(node.id);
              setEditingConnections(false);
              onShowSourceChange(false);
            }}
            fitView
            minZoom={0.25}
            maxZoom={2}
          >
            <Background color="#d4d4d4" gap={24} size={1} variant={BackgroundVariant.Dots} />
            <Controls showInteractive={false} />
            <ReactFlowPanel position="bottom-center">
              <button
                aria-label="Center workflow"
                className="center-workflow-button"
                title="Center workflow"
                type="button"
                onClick={() => void fitView({ duration: 300, padding: 0.2 })}
              >
                <span aria-hidden="true">⌾</span>
                Center
              </button>
            </ReactFlowPanel>
          </ReactFlow>
        )}
      </section>

      <aside className="source panel">
        <div className="right-tabs" role="tablist" aria-label="Right panel">
          <button
            className={!showAssistant ? "is-active" : ""}
            type="button"
            role="tab"
            aria-selected={!showAssistant}
            onClick={() => onShowAssistantChange(false)}
          >
            Editor
          </button>
          <button
            className={showAssistant ? "is-active" : ""}
            type="button"
            role="tab"
            aria-selected={showAssistant}
            onClick={() => onShowAssistantChange(true)}
          >
            <span aria-hidden="true">✦</span> AI assistant
          </button>
        </div>
        {showAssistant ? (
          <WorkflowChat source={source} onSourceChange={onSourceChange} />
        ) : !showSource && document !== undefined && selectedNode !== undefined ? (
          <div className="node-settings">
            <div className="node-settings__header">
              <h2>{selectedNode.data.label}</h2>
            </div>
            {selectedNode.type !== "trigger" && (
              <section className="connection-settings">
                <button
                  className="settings-action"
                  type="button"
                  onClick={() => setEditingConnections((editing) => !editing)}
                >
                  <span>{editingConnections ? "Done editing" : "Edit connectors"}</span>
                  <span aria-hidden="true">{editingConnections ? "✓" : "→"}</span>
                </button>
                {editingConnections && (
                  <div className="connection-picker">
                    <strong>Connect inputs from</strong>
                    {(document?.nodes ?? [])
                      .filter(({ id }) => id !== selectedNode.id)
                      .map((node) => {
                        const connected = (document?.edges ?? []).some(
                          (edge) => edge.source === node.id && edge.target === selectedNode.id,
                        );
                        return (
                          <button
                            className={connected ? "is-connected" : ""}
                            key={node.id}
                            type="button"
                            onClick={() => toggleIncomingConnection(node.id)}
                          >
                            <span>
                              <small>{node.type}</small>
                              <b>{node.data.label}</b>
                            </span>
                            <i aria-hidden="true">{connected ? "✓" : "+"}</i>
                          </button>
                        );
                      })}
                  </div>
                )}
              </section>
            )}
            <SettingField label="Name">
              <input
                value={selectedNode.data.label}
                onChange={(event) => updateSelectedNode("label", event.target.value)}
              />
            </SettingField>
            {selectedNode.type !== "connector" && selectedNode.type !== "decider" && (
              <SettingField label="Description">
                <textarea
                  rows={3}
                  value={selectedNode.data.description}
                  onChange={(event) => updateSelectedNode("description", event.target.value)}
                />
              </SettingField>
            )}
            {selectedNode.type === "trigger" && (
              <>
                <SettingField label="Trigger type">
                  <SettingDropdown
                    value={selectedNode.data.trigger.type}
                    options={[
                      { value: "manual", label: "Manual" },
                      { value: "scheduled", label: "Scheduled" },
                      { value: "reactive", label: "Reactive" },
                    ]}
                    onChange={(value) => updateSelectedNode("triggerType", value)}
                  />
                </SettingField>
                {selectedNode.data.trigger.type === "scheduled" && (
                  <SettingField label="Cron schedule">
                    <input
                      value={selectedNode.data.trigger.cron}
                      onChange={(event) => updateSelectedNode("cron", event.target.value)}
                    />
                  </SettingField>
                )}
                {selectedNode.data.trigger.type === "reactive" && (
                  <SettingField label="Event name">
                    <input
                      value={selectedNode.data.trigger.event}
                      onChange={(event) => updateSelectedNode("event", event.target.value)}
                    />
                  </SettingField>
                )}
                <SettingField label="JSON payload">
                  <textarea
                    rows={7}
                    value={selectedNode.data.trigger.payload}
                    onChange={(event) => updateSelectedNode("payload", event.target.value)}
                  />
                </SettingField>
                <button
                  className="run-button"
                  type="button"
                  disabled={triggerState === "starting"}
                  onClick={() => void onTrigger(selectedNode.data.trigger.payload)}
                >
                  {triggerState === "starting"
                    ? "Starting…"
                    : triggerState === "started"
                      ? "Workflow started"
                      : triggerState === "error"
                        ? "Invalid payload or start failed"
                        : "Run workflow"}
                </button>
              </>
            )}
            {selectedNode.type === "input" && (
              <SettingField label="Input type">
                <SettingDropdown
                  value={selectedNode.data.input.type}
                  options={[
                    { value: "jira", label: "Jira" },
                    { value: "workers-observability", label: "Workers Observability" },
                  ]}
                  onChange={(value) => updateSelectedNode("inputType", value)}
                />
              </SettingField>
            )}
            {selectedNode.type === "input" && selectedNode.data.input.type === "jira" && (
              <SettingField label="JQL">
                <textarea
                  rows={4}
                  value={selectedNode.data.input.jql}
                  onChange={(event) => updateSelectedNode("jql", event.target.value)}
                />
              </SettingField>
            )}
            {selectedNode.type === "input" &&
              selectedNode.data.input.type === "workers-observability" && (
                <>
                  <SettingField label="Account ID">
                    <input
                      value={selectedNode.data.input.accountId}
                      onChange={(event) => updateSelectedNode("accountId", event.target.value)}
                    />
                  </SettingField>
                  <SettingField label="Query">
                    <textarea
                      rows={5}
                      value={selectedNode.data.input.query}
                      onChange={(event) => updateSelectedNode("query", event.target.value)}
                    />
                  </SettingField>
                </>
              )}
            {(selectedNode.type === "connector" || selectedNode.type === "decider") && (
              <>
                <SettingField label="Model">
                  <SettingDropdown
                    value={selectedNode.data.model}
                    options={[
                      { value: AI_GATEWAY_AUTO_MODEL, label: "AI Gateway · Automatic" },
                      ...(AI_MODELS.includes(
                        selectedNode.data.model as (typeof AI_MODELS)[number],
                      ) || selectedNode.data.model === AI_GATEWAY_AUTO_MODEL
                        ? []
                        : [{ value: selectedNode.data.model, label: selectedNode.data.model }]),
                      ...AI_MODELS.map((model) => ({
                        value: model,
                        label: model.replace("@cf/", ""),
                      })),
                    ]}
                    onChange={(value) => updateSelectedNode("model", value)}
                  />
                </SettingField>
                <SettingField label="Prompt">
                  <textarea
                    rows={7}
                    value={selectedNode.data.prompt}
                    onChange={(event) => updateSelectedNode("prompt", event.target.value)}
                  />
                </SettingField>
              </>
            )}
            {selectedNode.type === "output" && (
              <SettingField label="Output type">
                <SettingDropdown
                  value={selectedNode.data.output.type}
                  options={[
                    { value: "text", label: "Markdown text" },
                    { value: "csv", label: "CSV" },
                    { value: "emails", label: "Email" },
                    { value: "site", label: "Generated site" },
                  ]}
                  onChange={(value) => updateSelectedNode("outputType", value)}
                />
              </SettingField>
            )}
            {selectedNode.type === "output" && selectedNode.data.output.type === "csv" && (
              <>
                <SettingField label="Delimiter">
                  <input
                    value={selectedNode.data.output.delimiter}
                    onChange={(event) => updateSelectedNode("delimiter", event.target.value)}
                  />
                </SettingField>
                <label className="setting-row setting-row--checkbox">
                  <span>
                    <strong>Include headers</strong>
                  </span>
                  <input
                    type="checkbox"
                    checked={selectedNode.data.output.includeHeaders}
                    onChange={(event) => updateSelectedNode("includeHeaders", event.target.checked)}
                  />
                </label>
              </>
            )}
            {selectedNode.type === "output" && selectedNode.data.output.type === "emails" && (
              <>
                <SettingField label="Recipients">
                  <textarea
                    rows={3}
                    value={selectedNode.data.output.recipients.join(", ")}
                    onChange={(event) => updateSelectedNode("recipients", event.target.value)}
                  />
                </SettingField>
                <SettingField label="Subject">
                  <input
                    value={selectedNode.data.output.subject}
                    onChange={(event) => updateSelectedNode("subject", event.target.value)}
                  />
                </SettingField>
              </>
            )}
            {selectedNode.type === "output" && selectedNode.data.output.type === "site" && (
              <>
                <SettingField label="Project name">
                  <input
                    value={selectedNode.data.output.projectName}
                    onChange={(event) => updateSelectedNode("projectName", event.target.value)}
                  />
                </SettingField>
                <SettingField label="Runtime">
                  <SettingDropdown
                    value={selectedNode.data.output.runtime}
                    options={[
                      { value: "sandbox", label: "Sandbox" },
                      { value: "container", label: "Container" },
                    ]}
                    onChange={(value) => updateSelectedNode("runtime", value)}
                  />
                </SettingField>
                <SettingField label="Database">
                  <SettingDropdown
                    value={selectedNode.data.output.database}
                    options={[
                      { value: "durable-object", label: "Durable Object SQLite" },
                      { value: "d1", label: "D1" },
                    ]}
                    onChange={(value) => updateSelectedNode("database", value)}
                  />
                </SettingField>
                <SettingField label="Files">
                  <output>{selectedNode.data.output.files.length} source files</output>
                </SettingField>
              </>
            )}
            <button className="delete-button" type="button" onClick={deleteSelectedNode}>
              Delete step
            </button>
          </div>
        ) : showSource ? (
          <>
            <div className="panel__heading source__heading">
              <span>03</span>
              <h2>JSONC source</h2>
              <i className={Result.isSuccess(parsed) ? "is-valid" : "is-invalid"}>
                {Result.isSuccess(parsed) ? "Valid" : "Invalid"}
              </i>
            </div>
            <p className="panel__hint">Edit the document directly or use the canvas.</p>
            <textarea
              aria-label="Workflow JSONC source"
              className="source__editor"
              spellCheck={false}
              value={source}
              onChange={(event) => onSourceChange(event.target.value)}
            />
            {Result.isFailure(parsed) && (
              <div className="source__error" role="alert">
                {parsed.failure.message}
                {parsed.failure.offset === undefined ? "" : ` at offset ${parsed.failure.offset}`}
              </div>
            )}
          </>
        ) : (
          <div className="sidebar-empty">
            <strong>Select a step</strong>
            <span>Click any node on the canvas to edit its settings.</span>
          </div>
        )}
      </aside>
    </div>
  );
}

function SettingField({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <label className="setting-row">
      <span>
        <strong>{label}</strong>
      </span>
      {children}
    </label>
  );
}

function SettingDropdown({
  value,
  options,
  onChange,
}: {
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const active = options.find((option) => option.value === value);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !ref.current?.contains(event.target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div className="settings-dropdown" ref={ref}>
      <button
        className="settings-dropdown__trigger"
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((visible) => !visible)}
      >
        <span>{active?.label ?? value}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <ul className="settings-dropdown__menu" role="listbox">
          {options.map((option) => (
            <li key={option.value} role="option" aria-selected={option.value === value}>
              <button
                className={option.value === value ? "is-active" : ""}
                type="button"
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
              >
                {option.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type PersistenceState = "loading" | "saving" | "saved" | "error";

type WorkflowInstance = {
  readonly id: string;
  readonly createdAt: string;
  readonly status: string;
  readonly error?: { readonly name: string; readonly message: string };
  readonly output?: unknown;
};

function InstancesPage() {
  const [instances, setInstances] = useState<ReadonlyArray<WorkflowInstance>>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/workflows");
        if (!response.ok) throw new Error("Unable to load instances");
        const next = (await response.json()) as Array<WorkflowInstance>;
        if (active) {
          setInstances(next);
          setLoadError(false);
        }
      } catch {
        if (active) setLoadError(true);
      }
    };
    void load();
    const interval = window.setInterval(() => void load(), 2_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  const selected = instances.find(({ id }) => id === selectedId);
  return (
    <main className="instances-page">
      <section className="instances-list">
        <div className="instances-heading">
          <div>
            <span>Workflow activity</span>
            <h1>Instances</h1>
          </div>
          <strong>{instances.filter(({ status }) => status === "running").length} running</strong>
        </div>
        {loadError ? (
          <p className="instances-empty">Instances could not be loaded.</p>
        ) : instances.length === 0 ? (
          <p className="instances-empty">
            No workflow instances yet. Use a Trigger block to start one.
          </p>
        ) : (
          <div className="instance-rows">
            {instances.map((instance) => (
              <button key={instance.id} type="button" onClick={() => setSelectedId(instance.id)}>
                <i className={`status-dot status-dot--${instance.status}`} />
                <span>
                  <strong>{instance.id}</strong>
                  <small>{new Date(instance.createdAt).toLocaleString()}</small>
                </span>
                <b>{instance.status}</b>
              </button>
            ))}
          </div>
        )}
      </section>
      <aside className="instance-detail">
        {selected === undefined ? (
          <div className="sidebar-empty">
            <strong>Select an instance</strong>
            <span>Inspect its current state and result.</span>
          </div>
        ) : (
          <div className="instance-detail__content">
            <span>Instance</span>
            <h2>{selected.id}</h2>
            <dl>
              <dt>Status</dt>
              <dd>{selected.status}</dd>
              <dt>Started</dt>
              <dd>{new Date(selected.createdAt).toLocaleString()}</dd>
              <dt>Current activity</dt>
              <dd>{selected.status === "running" ? "Processing request" : "No active step"}</dd>
            </dl>
            {(selected.output !== undefined || selected.error !== undefined) && (
              <pre>{JSON.stringify(selected.output ?? selected.error, null, 2)}</pre>
            )}
          </div>
        )}
      </aside>
    </main>
  );
}

function SitesPage({ source }: { readonly source: string }) {
  const parsed = useMemo(() => parseWorkflowDocument(source), [source]);
  const sites = useMemo(
    () =>
      Result.isSuccess(parsed)
        ? parsed.success.nodes.flatMap((node) =>
            node.type === "output" && node.data.output.type === "site"
              ? [{ id: node.id, site: node.data.output }]
              : [],
          )
        : [],
    [parsed],
  );
  const [selectedId, setSelectedId] = useState<string>();
  const selected = sites.find(({ id }) => id === selectedId);

  return (
    <main className="instances-page sites-page">
      <section className="instances-list">
        <div className="instances-heading">
          <div>
            <span>Generated projects</span>
            <h1>Sites</h1>
          </div>
          <strong>{sites.length} total</strong>
        </div>
        {Result.isFailure(parsed) ? (
          <p className="instances-empty">Sites cannot be loaded while the workflow is invalid.</p>
        ) : sites.length === 0 ? (
          <p className="instances-empty">No rendered sites yet. Add a Generated site output.</p>
        ) : (
          <div className="instance-rows site-rows">
            {sites.map(({ id, site }) => (
              <button key={id} type="button" onClick={() => setSelectedId(id)}>
                <i className="site-icon" aria-hidden="true">
                  ↗
                </i>
                <span>
                  <strong>{site.projectName}</strong>
                  <small>{site.files.length} source files</small>
                </span>
                <b>{site.runtime}</b>
              </button>
            ))}
          </div>
        )}
      </section>
      <aside className="instance-detail site-detail">
        {selected === undefined ? (
          <div className="sidebar-empty">
            <strong>Select a site</strong>
            <span>View its rendered output and source files.</span>
          </div>
        ) : (
          <div className="site-detail__content">
            <div className="site-detail__heading">
              <span>Rendered site</span>
              <h2>{selected.site.projectName}</h2>
              <small>
                {selected.site.runtime} · {selected.site.database}
              </small>
            </div>
            <iframe
              className="site-preview"
              title={`${selected.site.projectName} preview`}
              sandbox="allow-scripts"
              srcDoc={renderSitePreview(selected.site)}
            />
            <div className="site-files">
              <strong>Source files</strong>
              <ul>
                {selected.site.files.map(({ path }) => (
                  <li key={path}>{path}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </aside>
    </main>
  );
}

/** Render the JSONC-backed workflow builder. */
export function App() {
  const [source, setSource] = useState(INITIAL_WORKFLOW_SOURCE);
  const [showSource, setShowSource] = useState(false);
  const [showAssistant, setShowAssistant] = useState(false);
  const [persistenceState, setPersistenceState] = useState<PersistenceState>("loading");
  const [isHydrated, setIsHydrated] = useState(false);
  const [page, setPage] = useState<"builder" | "instances" | "sites">("builder");
  const [triggerState, setTriggerState] = useState<"idle" | "starting" | "started" | "error">(
    "idle",
  );

  const triggerWorkflow = useCallback(
    async (payloadSource: string) => {
      setTriggerState("starting");
      try {
        const payload: unknown = JSON.parse(payloadSource);
        await Effect.runPromise(saveBrowserWorkflow(source));
        const response = await fetch("/api/workflows", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!response.ok) throw new Error("Workflow did not start");
        setTriggerState("started");
        window.setTimeout(() => setTriggerState("idle"), 2_000);
      } catch {
        setTriggerState("error");
      }
    },
    [source],
  );

  useEffect(() => {
    let active = true;
    void Effect.runPromise(Effect.result(loadBrowserWorkflow())).then((result) => {
      if (!active) return;
      if (Result.isSuccess(result) && result.success !== undefined) setSource(result.success);
      setPersistenceState(Result.isSuccess(result) ? "saved" : "error");
      setIsHydrated(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isHydrated || Result.isFailure(parseWorkflowDocument(source))) return;
    const timeout = window.setTimeout(() => {
      setPersistenceState("saving");
      void Effect.runPromise(Effect.result(saveBrowserWorkflow(source))).then((result) => {
        setPersistenceState(Result.isSuccess(result) ? "saved" : "error");
      });
    }, 500);
    return () => window.clearTimeout(timeout);
  }, [isHydrated, source]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark">CF</span>
          <strong>Workflow Builder</strong>
          <span className="badge">Prototype</span>
          <nav className="topnav" aria-label="Primary">
            <button
              className={page === "builder" ? "is-active" : ""}
              type="button"
              onClick={() => setPage("builder")}
            >
              Builder
            </button>
            <button
              className={page === "instances" ? "is-active" : ""}
              type="button"
              onClick={() => setPage("instances")}
            >
              Instances
            </button>
            <button
              className={page === "sites" ? "is-active" : ""}
              type="button"
              onClick={() => setPage("sites")}
            >
              Sites
            </button>
          </nav>
        </div>
        {page === "builder" && (
          <div className="topbar__actions">
            <span>
              {persistenceState === "loading"
                ? "Loading browser workflow…"
                : persistenceState === "saving"
                  ? "Saving to Durable Object…"
                  : persistenceState === "error"
                    ? "Durable Object unavailable"
                    : "Saved for this browser"}
            </span>
            <button
              type="button"
              onClick={() => {
                setShowAssistant(false);
                setShowSource((visible) => !visible);
              }}
            >
              {showSource ? "Close source" : "Source"}
            </button>
            <button type="button" onClick={() => setSource(INITIAL_WORKFLOW_SOURCE)}>
              Reset canvas
            </button>
          </div>
        )}
      </header>
      {page === "instances" ? (
        <InstancesPage />
      ) : page === "sites" ? (
        <SitesPage source={source} />
      ) : (
        <ReactFlowProvider>
          <WorkflowEditor
            source={source}
            onSourceChange={setSource}
            showSource={showSource}
            onShowSourceChange={setShowSource}
            onTrigger={triggerWorkflow}
            triggerState={triggerState}
            showAssistant={showAssistant}
            onShowAssistantChange={setShowAssistant}
          />
        </ReactFlowProvider>
      )}
    </div>
  );
}
