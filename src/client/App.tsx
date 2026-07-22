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
import { useCallback, useMemo, useState, type DragEvent } from "react";
import { StepNode } from "./StepNode.tsx";
import {
  INITIAL_WORKFLOW_SOURCE,
  parseWorkflowDocument,
  serializeWorkflowDocument,
  type StepKind,
  type WorkflowDocument,
  type WorkflowEdge,
  type WorkflowNode,
} from "./workflow-document.ts";

const PALETTE: ReadonlyArray<{
  readonly kind: StepKind;
  readonly label: string;
  readonly mark: string;
  readonly description: string;
}> = [
  { kind: "trigger", label: "Trigger", mark: "▶", description: "Start the workflow" },
  { kind: "action", label: "Action", mark: "□", description: "Run an operation" },
  { kind: "decision", label: "Decision", mark: "◇", description: "Branch on a condition" },
  { kind: "delay", label: "Delay", mark: "◷", description: "Wait before continuing" },
];

const NODE_TYPES = { step: StepNode } as const;

function isStepKind(value: string): value is StepKind {
  return PALETTE.some(({ kind }) => kind === value);
}

type WorkflowEditorProps = {
  readonly source: string;
  readonly onSourceChange: (source: string) => void;
};

function WorkflowEditor({ source, onSourceChange }: WorkflowEditorProps) {
  const parsed = useMemo(() => parseWorkflowDocument(source), [source]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const { screenToFlowPosition } = useReactFlow<WorkflowNode, WorkflowEdge>();
  const document = parsed._tag === "ok" ? parsed.value : undefined;
  const selectedNode = document?.nodes.find(({ id }) => id === selectedNodeId);

  const updateDocument = useCallback(
    (nextDocument: WorkflowDocument) => onSourceChange(serializeWorkflowDocument(nextDocument)),
    [onSourceChange],
  );

  const onNodesChange = useCallback(
    (changes: Array<NodeChange<WorkflowNode>>) => {
      if (document === undefined) return;
      updateDocument({ ...document, nodes: applyNodeChanges(changes, [...document.nodes]) });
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
      const kind = event.dataTransfer.getData("application/workflow-step");
      if (!isStepKind(kind)) return;
      const paletteItem = PALETTE.find((item) => item.kind === kind);
      if (paletteItem === undefined) return;
      const id = `${kind}-${crypto.randomUUID().slice(0, 8)}`;
      const node: WorkflowNode = {
        id,
        type: "step",
        position: screenToFlowPosition({ x: event.clientX, y: event.clientY }),
        data: { kind, label: paletteItem.label, description: paletteItem.description },
      };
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
          node.id === selectedNode.id ? { ...node, data: { ...node.data, [field]: value } } : node,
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
              key={item.kind}
              onDragStart={(event) => {
                event.dataTransfer.setData("application/workflow-step", item.kind);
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
          <ReactFlow<WorkflowNode, WorkflowEdge>
            nodes={document.nodes.map((node) => ({
              ...node,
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
          <i className={parsed._tag === "ok" ? "is-valid" : "is-invalid"}>
            {parsed._tag === "ok" ? "Valid" : "Invalid"}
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
        {parsed._tag === "error" && (
          <div className="source__error" role="alert">
            {parsed.error.message}
            {parsed.error.offset === undefined ? "" : ` at offset ${parsed.error.offset}`}
          </div>
        )}
      </aside>
    </div>
  );
}

/** Render the JSONC-backed workflow builder. */
export function App() {
  const [source, setSource] = useState(INITIAL_WORKFLOW_SOURCE);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark">CF</span>
          <strong>Workflow Builder</strong>
          <span className="badge">Prototype</span>
        </div>
        <div className="topbar__actions">
          <span>JSONC autosaved locally</span>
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
