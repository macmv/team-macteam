import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  Panel as ReactFlowPanel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import { Effect, Result } from "effect";
import { useCallback, useEffect, useMemo, useState, type DragEvent } from "react";
import { loadBrowserWorkflow, saveBrowserWorkflow } from "./browser-workflow.ts";
import { fromFlowNode, StepNode, toFlowNode, type FlowNode } from "./StepNode.tsx";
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
  readonly description: string;
}> = [
  { type: "trigger", label: "Trigger", mark: "!", description: "Start the workflow manually" },
  { type: "input", label: "Input", mark: "↳", description: "Import source data" },
  { type: "connector", label: "AI connector", mark: "◇", description: "Transform with a model" },
  { type: "output", label: "Output", mark: "↗", description: "Publish the result" },
];

const NODE_TYPES = {
  trigger: StepNode,
  input: StepNode,
  connector: StepNode,
  output: StepNode,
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
      return { ...node, data: { ...node.data, [field]: value } };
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
      if (field === "payload") return { ...node, data: { ...node.data, payload: String(value) } };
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
                ? { type: "site" as const, projectName: "workflow-site", bindings: [] }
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
};

function WorkflowEditor({
  source,
  onSourceChange,
  showSource,
  onShowSourceChange,
  onTrigger,
  triggerState,
}: WorkflowEditorProps) {
  const parsed = useMemo(() => parseWorkflowDocument(source), [source]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const { fitView, screenToFlowPosition } = useReactFlow<FlowNode, WorkflowEdge>();
  const document = Result.isSuccess(parsed) ? parsed.success : undefined;
  const selectedNode = document?.nodes.find(({ id }) => id === selectedNodeId);

  const updateDocument = useCallback(
    (nextDocument: WorkflowDocument) => onSourceChange(serializeWorkflowDocument(nextDocument)),
    [onSourceChange],
  );

  const onNodesChange = useCallback(
    (changes: Array<NodeChange<FlowNode>>) => {
      if (document === undefined) return;
      const nodes = applyNodeChanges(changes, document.nodes.map(toFlowNode)).map(fromFlowNode);
      updateDocument({ ...document, nodes });
    },
    [document, updateDocument],
  );

  const onEdgesChange = useCallback(
    (changes: Array<EdgeChange<WorkflowEdge>>) => {
      if (document === undefined) return;
      updateDocument({ ...document, edges: applyEdgeChanges(changes, [...document.edges]) });
    },
    [document, updateDocument],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (document === undefined) return;
      updateDocument({ ...document, edges: addEdge(connection, [...document.edges]) });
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
                <small>{item.description}</small>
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
            nodes={document.nodes.map((node) => ({
              ...toFlowNode(node),
              selected: node.id === selectedNodeId,
            }))}
            edges={[...document.edges]}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onDrop={onDrop}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }}
            onNodeClick={(_event, node) => {
              setSelectedNodeId(node.id);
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
        {!showSource && selectedNode !== undefined ? (
          <div className="node-settings">
            <div className="node-settings__header">
              <h2>{selectedNode.data.label}</h2>
            </div>
            <SettingField label="Name">
              <input
                value={selectedNode.data.label}
                onChange={(event) => updateSelectedNode("label", event.target.value)}
              />
            </SettingField>
            <SettingField label="Description">
              <textarea
                rows={3}
                value={selectedNode.data.description}
                onChange={(event) => updateSelectedNode("description", event.target.value)}
              />
            </SettingField>
            {selectedNode.type === "trigger" && (
              <>
                <SettingField label="JSON payload">
                  <textarea
                    rows={7}
                    value={selectedNode.data.payload}
                    onChange={(event) => updateSelectedNode("payload", event.target.value)}
                  />
                </SettingField>
                <button
                  className="run-button"
                  type="button"
                  disabled={triggerState === "starting"}
                  onClick={() => void onTrigger(selectedNode.data.payload)}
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
                <select
                  value={selectedNode.data.input.type}
                  onChange={(event) => updateSelectedNode("inputType", event.target.value)}
                >
                  <option value="jira">Jira</option>
                  <option value="workers-observability">Workers Observability</option>
                </select>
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
            {selectedNode.type === "connector" && (
              <>
                <SettingField label="Model">
                  <select
                    value={selectedNode.data.model}
                    onChange={(event) => updateSelectedNode("model", event.target.value)}
                  >
                    {!AI_MODELS.includes(selectedNode.data.model as (typeof AI_MODELS)[number]) && (
                      <option value={selectedNode.data.model}>{selectedNode.data.model}</option>
                    )}
                    {AI_MODELS.map((model) => (
                      <option key={model} value={model}>
                        {model.replace("@cf/", "")}
                      </option>
                    ))}
                  </select>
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
                <select
                  value={selectedNode.data.output.type}
                  onChange={(event) => updateSelectedNode("outputType", event.target.value)}
                >
                  <option value="text">Markdown text</option>
                  <option value="csv">CSV</option>
                  <option value="emails">Email</option>
                  <option value="site">Generated site</option>
                </select>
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
              <SettingField label="Project name">
                <input
                  value={selectedNode.data.output.projectName}
                  onChange={(event) => updateSelectedNode("projectName", event.target.value)}
                />
              </SettingField>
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

/** Render the JSONC-backed workflow builder. */
export function App() {
  const [source, setSource] = useState(INITIAL_WORKFLOW_SOURCE);
  const [showSource, setShowSource] = useState(false);
  const [persistenceState, setPersistenceState] = useState<PersistenceState>("loading");
  const [isHydrated, setIsHydrated] = useState(false);
  const [page, setPage] = useState<"builder" | "instances">("builder");
  const [triggerState, setTriggerState] = useState<"idle" | "starting" | "started" | "error">(
    "idle",
  );

  const triggerWorkflow = useCallback(async (payloadSource: string) => {
    setTriggerState("starting");
    try {
      const payload: unknown = JSON.parse(payloadSource);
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
  }, []);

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
            <button type="button" onClick={() => setShowSource((visible) => !visible)}>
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
      ) : (
        <ReactFlowProvider>
          <WorkflowEditor
            source={source}
            onSourceChange={setSource}
            showSource={showSource}
            onShowSourceChange={setShowSource}
            onTrigger={triggerWorkflow}
            triggerState={triggerState}
          />
        </ReactFlowProvider>
      )}
    </div>
  );
}
