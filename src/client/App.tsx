import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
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
  { type: "input", label: "Input", mark: "↳", description: "Import source data" },
  { type: "connector", label: "AI connector", mark: "◇", description: "Transform with a model" },
  { type: "output", label: "Output", mark: "↗", description: "Publish the result" },
];

const NODE_TYPES = { input: StepNode, connector: StepNode, output: StepNode } as const;

function isWorkflowNodeType(value: string): value is WorkflowNode["type"] {
  return PALETTE.some(({ type }) => type === value);
}

function updateWorkflowNodeText(
  node: WorkflowNode,
  field: "label" | "description",
  value: string,
): WorkflowNode {
  switch (node.type) {
    case "input":
      return { ...node, data: { ...node.data, [field]: value } };
    case "connector":
      return { ...node, data: { ...node.data, [field]: value } };
    case "output":
      return { ...node, data: { ...node.data, [field]: value } };
  }
}

type WorkflowEditorProps = {
  readonly source: string;
  readonly onSourceChange: (source: string) => void;
};

function WorkflowEditor({ source, onSourceChange }: WorkflowEditorProps) {
  const parsed = useMemo(() => parseWorkflowDocument(source), [source]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const { screenToFlowPosition } = useReactFlow<FlowNode, WorkflowEdge>();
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
    },
    [document, screenToFlowPosition, updateDocument],
  );

  const updateSelectedNode = useCallback(
    (field: "label" | "description", value: string) => {
      if (document === undefined || selectedNode === undefined) return;
      updateDocument({
        ...document,
        nodes: document.nodes.map((node) =>
          node.id === selectedNode.id ? updateWorkflowNodeText(node, field, value) : node,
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

        {selectedNode !== undefined && (
          <section className="inspector">
            <div className="panel__heading">
              <span>02</span>
              <h2>Selected</h2>
            </div>
            <label>
              Label
              <input
                value={selectedNode.data.label}
                onChange={(event) => updateSelectedNode("label", event.target.value)}
              />
            </label>
            <label>
              Description
              <textarea
                rows={3}
                value={selectedNode.data.description}
                onChange={(event) => updateSelectedNode("description", event.target.value)}
              />
            </label>
            <button className="delete-button" type="button" onClick={deleteSelectedNode}>
              Delete step
            </button>
          </section>
        )}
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
            onNodeClick={(_event, node) => setSelectedNodeId(node.id)}
            onPaneClick={() => setSelectedNodeId(undefined)}
            fitView
            minZoom={0.25}
            maxZoom={2}
          >
            <Background color="#d4d4d4" gap={24} size={1} variant={BackgroundVariant.Dots} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable nodeColor="#ffffff" nodeStrokeColor="#000000" />
          </ReactFlow>
        )}
      </section>

      <aside className="source panel">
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
      </aside>
    </div>
  );
}

type PersistenceState = "loading" | "saving" | "saved" | "error";

/** Render the JSONC-backed workflow builder. */
export function App() {
  const [source, setSource] = useState(INITIAL_WORKFLOW_SOURCE);
  const [persistenceState, setPersistenceState] = useState<PersistenceState>("loading");
  const [isHydrated, setIsHydrated] = useState(false);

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
        </div>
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
          <button type="button" onClick={() => setSource(INITIAL_WORKFLOW_SOURCE)}>
            Reset canvas
          </button>
        </div>
      </header>
      <ReactFlowProvider>
        <WorkflowEditor source={source} onSourceChange={setSource} />
      </ReactFlowProvider>
    </div>
  );
}
