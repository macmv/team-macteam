/* oxlint-disable import/max-dependencies -- this component composes the application's primary views */
import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  ControlButton,
  Controls,
  MarkerType,
  Panel as ReactFlowPanel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type EdgeChange,
  type NodeChange,
  type OnNodeDrag,
} from "@xyflow/react";
import { createSmartEdge } from "@tisoap/react-flow-smart-edge";
import { Effect, Result } from "effect";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { loadBrowserWorkflow, saveBrowserWorkflow } from "./browser-workflow.ts";
import faviconUrl from "./favicon.svg";
import { renderSitePreview } from "./site-preview.ts";
import { TurnstileWidget } from "./TurnstileWidget.tsx";
import { fetchTurnstileSiteKey } from "./turnstile.ts";
import { WorkflowChat } from "./WorkflowChat.tsx";
import { StepNode, toFlowNode, type FlowNode } from "./StepNode.tsx";
import { AI_GATEWAY_AUTO_MODEL } from "../shared/workflow-schema.ts";
import {
  INITIAL_WORKFLOW_SOURCE,
  makeWorkflowNode,
  parseWorkflowDocument,
  serializeWorkflowDocument,
  updateWorkflowNodeDetail,
  updateWorkflowNodeText,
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
  {
    type: "connector",
    label: "Connector",
    mark: "◇",
    description: "Transform data with an AI prompt",
  },
  { type: "decider", label: "AI Decider", mark: "?", description: "Choose the next step" },
  { type: "output", label: "Output", mark: "↗", description: "Publish the result" },
];

const NODE_TYPES = {
  trigger: StepNode,
  input: StepNode,
  connector: StepNode,
  decider: StepNode,
  output: StepNode,
} as const;

const ObstacleAvoidingSmoothStepEdge = createSmartEdge("smoothstep", {
  gridRatio: 10,
  nodePadding: 16,
});
const EDGE_TYPES = { obstacleAvoidingSmoothStep: ObstacleAvoidingSmoothStepEdge } as const;
const DEFAULT_EDGE_OPTIONS = {
  type: "obstacleAvoidingSmoothStep",
  markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: "#111111" },
} as const;

const AI_MODELS = [
  "@cf/openai/gpt-oss-120b",
  "@cf/zai-org/glm-4.7-flash",
  "@cf/meta/llama-4-scout-17b-16e-instruct",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-3.1-8b-instruct-fast",
  "@cf/mistralai/mistral-small-3.1-24b-instruct",
] as const;

function modelDisplayName(model: string): string {
  return model === AI_GATEWAY_AUTO_MODEL ? "Cloudflare AI Gateway" : model.replace("@cf/", "");
}

function isWorkflowNodeType(value: string): value is WorkflowNode["type"] {
  return PALETTE.some(({ type }) => type === value);
}

function getNodeEditorDescription(node: WorkflowNode): string {
  switch (node.type) {
    case "trigger":
    case "output":
      return node.data.description;
    case "input":
      return node.data.input.type === "jira"
        ? "Imports Jira issues so they can be processed by the workflow."
        : "Queries Workers Observability logs and makes the results available to the workflow.";
    case "connector":
      return "Uses AI to transform information received from connected blocks.";
    case "decider":
      return "Uses AI to choose which path the workflow should take next.";
  }
}

type WorkflowEditorProps = {
  readonly source: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly onSourceChange: (source: string, historyGroup?: string) => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly showSource: boolean;
  readonly onShowSourceChange: (showSource: boolean) => void;
  readonly onTrigger: (payload: string) => Promise<void>;
  readonly triggerState: "idle" | "starting" | "started" | "error";
  readonly showAssistant: boolean;
  readonly onShowAssistantChange: (showAssistant: boolean) => void;
  readonly turnstileSiteKey: string | undefined;
  readonly onTurnstileToken: (token: string | undefined) => void;
  readonly turnstileResetNonce: number;
};

function WorkflowEditor({
  source,
  canUndo,
  canRedo,
  onSourceChange,
  onUndo,
  onRedo,
  showSource,
  onShowSourceChange,
  onTrigger,
  triggerState,
  showAssistant,
  onShowAssistantChange,
  turnstileSiteKey,
  onTurnstileToken,
  turnstileResetNonce,
}: WorkflowEditorProps) {
  const parsed = useMemo(() => parseWorkflowDocument(source), [source]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>();
  const [deleteConfirmationNodeId, setDeleteConfirmationNodeId] = useState<string>();
  const [editingConnections, setEditingConnections] = useState(false);
  const [previewNodeId, setPreviewNodeId] = useState<string>();
  const [draggedNodeType, setDraggedNodeType] = useState<WorkflowNode["type"]>();
  const [placementNodeType, setPlacementNodeType] = useState<WorkflowNode["type"]>();
  const [dropPreview, setDropPreview] = useState<{
    readonly type: WorkflowNode["type"];
    readonly position: { readonly x: number; readonly y: number };
  }>();
  const [undoToast, setUndoToast] = useState<{ readonly id: number; readonly message: string }>();
  const canvasRef = useRef<HTMLElement>(null);
  const [registryUpload, setRegistryUpload] = useState<"idle" | "uploading" | "uploaded" | "error">(
    "idle",
  );
  const { fitView, screenToFlowPosition } = useReactFlow<FlowNode, WorkflowEdge>();
  const document = Result.isSuccess(parsed) ? parsed.success : undefined;
  const selectedNode = document?.nodes.find(({ id }) => id === selectedNodeId);
  const selectedModel =
    selectedNode !== undefined && "model" in selectedNode.data
      ? selectedNode.data.model
      : undefined;
  const selectedPrompt =
    selectedNode !== undefined && "prompt" in selectedNode.data
      ? selectedNode.data.prompt
      : undefined;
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
    (nextDocument: WorkflowDocument, historyGroup?: string) =>
      onSourceChange(serializeWorkflowDocument(nextDocument), historyGroup),
    [onSourceChange],
  );

  const showUndoToast = useCallback((message: string) => {
    setUndoToast({ id: Date.now(), message });
  }, []);

  useEffect(() => {
    if (undoToast === undefined) return;
    const timeout = globalThis.setTimeout(() => setUndoToast(undefined), 4000);
    return () => globalThis.clearTimeout(timeout);
  }, [undoToast]);

  const uploadToRegistry = async () => {
    setRegistryUpload("uploading");
    try {
      const response = await fetch("/api/registry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source }),
      });
      setRegistryUpload(response.ok ? "uploaded" : "error");
    } catch {
      setRegistryUpload("error");
    }
  };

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
      updateDocument(
        {
          ...document,
          nodes: document.nodes.map((node) =>
            node.id === movedNode.id ? { ...node, position: movedNode.position } : node,
          ),
        },
        `move:${movedNode.id}`,
      );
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
      showUndoToast("Connection deleted");
    },
    [document, showUndoToast, updateDocument],
  );

  const placeNode = useCallback(
    (type: WorkflowNode["type"], position: { readonly x: number; readonly y: number }) => {
      if (document === undefined) return;
      const id = `${type}-${crypto.randomUUID().slice(0, 8)}`;
      const node = makeWorkflowNode(type, id, position);
      updateDocument({ ...document, nodes: [...document.nodes, node] });
      showUndoToast("Block added");
      setSelectedEdgeId(undefined);
      setSelectedNodeId(id);
      setEditingConnections(true);
      onShowSourceChange(false);
    },
    [document, onShowSourceChange, showUndoToast, updateDocument],
  );

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDraggedNodeType(undefined);
      setPlacementNodeType(undefined);
      setDropPreview(undefined);
      const type = event.dataTransfer.getData("application/workflow-step");
      if (!isWorkflowNodeType(type)) return;
      const cursorPosition = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      placeNode(type, { x: cursorPosition.x - 110, y: cursorPosition.y - 37 });
    },
    [placeNode, screenToFlowPosition],
  );

  const updateSelectedNode = useCallback(
    (field: string, value: string | boolean) => {
      if (document === undefined || selectedNode === undefined) return;
      updateDocument(
        {
          ...document,
          nodes: document.nodes.map((node): WorkflowNode => {
            if (node.id !== selectedNode.id) return node;
            if (field === "label" || field === "description") {
              return updateWorkflowNodeText(node, field, String(value));
            }
            if (
              field === "model" &&
              node.type === "connector" &&
              node.data.connectorType === "ai-transform"
            ) {
              return {
                ...node,
                data: {
                  ...node.data,
                  model: String(value),
                  label:
                    node.data.label === "AI transform"
                      ? modelDisplayName(String(value))
                      : node.data.label,
                },
              };
            }
            if (field === "model" && node.type === "decider") {
              return {
                ...node,
                data: {
                  ...node.data,
                  model: String(value),
                  label:
                    node.data.label === "AI Decider"
                      ? modelDisplayName(String(value))
                      : node.data.label,
                },
              };
            }
            return updateWorkflowNodeDetail(node, field, value);
          }),
        },
        `node:${selectedNode.id}:${field}`,
      );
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
    showUndoToast("Block deleted");
    setSelectedNodeId(undefined);
  }, [document, selectedNode, showUndoToast, updateDocument]);

  const deleteSelectedEdge = useCallback(() => {
    if (document === undefined || selectedEdgeId === undefined) return;
    updateDocument({
      ...document,
      edges: document.edges.filter(({ id }) => id !== selectedEdgeId),
    });
    showUndoToast("Connection deleted");
    setSelectedEdgeId(undefined);
  }, [document, selectedEdgeId, showUndoToast, updateDocument]);

  const confirmDeleteSelectedNode = useCallback(() => {
    if (selectedNode === undefined) return;
    if (deleteConfirmationNodeId !== selectedNode.id) {
      setDeleteConfirmationNodeId(selectedNode.id);
      return;
    }
    deleteSelectedNode();
    setDeleteConfirmationNodeId(undefined);
  }, [deleteConfirmationNodeId, deleteSelectedNode, selectedNode]);

  useEffect(() => {
    if (selectedNodeId === undefined && selectedEdgeId === undefined) return;
    const deleteOnKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input, textarea, select"))
      )
        return;
      event.preventDefault();
      if (selectedEdgeId) deleteSelectedEdge();
      else deleteSelectedNode();
    };
    globalThis.document.addEventListener("keydown", deleteOnKeyDown);
    return () => globalThis.document.removeEventListener("keydown", deleteOnKeyDown);
  }, [deleteSelectedEdge, deleteSelectedNode, selectedEdgeId, selectedNodeId]);

  useEffect(() => {
    const historyOnKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      const isUndo = key === "z" && !event.shiftKey;
      const isRedo = (key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey);
      if (!isUndo && !isRedo) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input, textarea, select"))
      )
        return;
      event.preventDefault();
      if (isUndo && canUndo) onUndo();
      if (isRedo && canRedo) onRedo();
    };
    globalThis.document.addEventListener("keydown", historyOnKeyDown);
    return () => globalThis.document.removeEventListener("keydown", historyOnKeyDown);
  }, [canRedo, canUndo, onRedo, onUndo]);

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
      showUndoToast(existing === undefined ? "Connection created" : "Connection deleted");
    },
    [document, selectedNode, showUndoToast, updateDocument],
  );

  const pickConnection = useCallback(
    (otherNodeId: string) => {
      if (document === undefined || selectedNode === undefined) return;
      const edgeSource = selectedNode.id;
      const edgeTarget = otherNodeId;
      const exists = document.edges.some(
        (edge) => edge.source === edgeSource && edge.target === edgeTarget,
      );
      if (!exists) {
        updateDocument({
          ...document,
          edges: addEdge(
            { source: edgeSource, target: edgeTarget, sourceHandle: null, targetHandle: null },
            [...document.edges],
          ),
        });
        showUndoToast("Connection created");
      }
      setPreviewNodeId(undefined);
      setEditingConnections(false);
    },
    [document, selectedNode, showUndoToast, updateDocument],
  );

  const startConnectionPicking = useCallback(
    (nodeId: string) => {
      setSelectedEdgeId(undefined);
      setSelectedNodeId(nodeId);
      setPreviewNodeId(undefined);
      setEditingConnections(true);
      onShowAssistantChange(false);
      onShowSourceChange(false);
    },
    [onShowAssistantChange, onShowSourceChange],
  );

  const updateMagneticTarget = useCallback(
    (clientX: number, clientY: number) => {
      if (!editingConnections || selectedNodeId === undefined) return;
      let closestNodeId: string | undefined;
      let closestDistance = 80;
      const nodeElements = canvasRef.current?.querySelectorAll<HTMLElement>(".react-flow__node");
      for (const element of nodeElements ?? []) {
        const nodeId = element.dataset.id;
        if (nodeId === undefined || nodeId === selectedNodeId || nodeId === "drop-preview")
          continue;
        const bounds = element.getBoundingClientRect();
        const distanceX = Math.max(bounds.left - clientX, 0, clientX - bounds.right);
        const distanceY = Math.max(bounds.top - clientY, 0, clientY - bounds.bottom);
        const distance = Math.hypot(distanceX, distanceY);
        if (distance < closestDistance) {
          closestDistance = distance;
          closestNodeId = nodeId;
        }
      }
      setPreviewNodeId((current) => (current === closestNodeId ? current : closestNodeId));
    },
    [editingConnections, selectedNodeId],
  );

  const dropGhost =
    dropPreview === undefined
      ? undefined
      : (() => {
          const projected = toFlowNode(
            makeWorkflowNode(dropPreview.type, "drop-preview", dropPreview.position),
          );
          return {
            ...projected,
            data: { label: projected.data.label, workflowNode: projected.data.workflowNode },
            className: "is-drop-preview",
            draggable: false,
            selectable: false,
          };
        })();
  const canvasNodes = [
    ...flowNodes.map((node) => ({
      ...node,
      ...(node.id === previewNodeId ? { className: "is-connection-target" } : {}),
      selected: node.id === selectedNodeId,
      data: { ...node.data, onStartConnectionPicking: startConnectionPicking },
    })),
    ...(dropGhost === undefined ? [] : [dropGhost]),
  ];

  const canvasEdges =
    editingConnections &&
    selectedNodeId !== undefined &&
    previewNodeId !== undefined &&
    previewNodeId !== selectedNodeId
      ? [
          ...(document?.edges ?? []),
          {
            id: "connection-preview",
            source: selectedNodeId,
            target: previewNodeId,
            className: "connection-preview",
            animated: true,
          },
        ]
      : [...(document?.edges ?? [])];
  const renderedEdges = canvasEdges.map((edge) => ({
    ...edge,
    selected: edge.id === selectedEdgeId,
  }));

  return (
    <div className="builder">
      {/* Invisible Turnstile challenge for the whole editor session; it runs
          once here instead of remounting each time a trigger step is edited. */}
      <TurnstileWidget
        siteKey={turnstileSiteKey}
        onToken={onTurnstileToken}
        resetNonce={turnstileResetNonce}
      />
      <aside className="palette panel">
        <div className="panel__heading">
          <h2>Steps</h2>
        </div>
        <p className="panel__description">
          Build AI-powered workflows that turn your inputs into useful, automated results.
        </p>
        <p className="panel__hint">Drag a step, or click one to place it.</p>
        <div className="palette__items">
          {PALETTE.map((item) => (
            <button
              className={`palette-item${placementNodeType === item.type ? " is-placing" : ""}`}
              draggable
              key={item.type}
              aria-pressed={placementNodeType === item.type}
              aria-describedby={
                item.description === undefined ? undefined : `palette-hint-${item.type}`
              }
              onDragStart={(event) => {
                event.dataTransfer.setData("application/workflow-step", item.type);
                event.dataTransfer.effectAllowed = "move";
                setDraggedNodeType(item.type);
              }}
              onDragEnd={() => {
                setDraggedNodeType(undefined);
                setDropPreview(undefined);
              }}
              onClick={() => {
                setDropPreview(undefined);
                setPlacementNodeType((current) => (current === item.type ? undefined : item.type));
              }}
              type="button"
            >
              <span aria-hidden="true">{item.mark}</span>
              <span>
                <strong>{item.label}</strong>
                {item.description !== undefined && (
                  <small id={`palette-hint-${item.type}`} role="tooltip">
                    {item.description}
                  </small>
                )}
              </span>
            </button>
          ))}
        </div>
      </aside>

      <section
        ref={canvasRef}
        className={`canvas${placementNodeType === undefined ? "" : " is-placing-block"}`}
        aria-label="Workflow canvas"
        onPointerMove={(event) => {
          updateMagneticTarget(event.clientX, event.clientY);
          if (placementNodeType === undefined) return;
          const cursorPosition = screenToFlowPosition({ x: event.clientX, y: event.clientY });
          setDropPreview({
            type: placementNodeType,
            position: { x: cursorPosition.x - 110, y: cursorPosition.y - 37 },
          });
        }}
        onPointerLeave={() => {
          if (editingConnections) setPreviewNodeId(undefined);
          if (placementNodeType !== undefined) setDropPreview(undefined);
        }}
      >
        {document === undefined ? (
          <div className="canvas-error">
            <strong>Canvas paused</strong>
            <span>Fix the JSONC source to continue editing visually.</span>
          </div>
        ) : (
          <ReactFlow<FlowNode, WorkflowEdge>
            className={editingConnections ? "is-picking-connection" : undefined}
            nodes={canvasNodes}
            edges={renderedEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            deleteKeyCode={null}
            defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
            onNodesChange={onNodesChange}
            onNodeDragStop={onNodeDragStop}
            onEdgesChange={onEdgesChange}
            onDrop={onDrop}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              if (draggedNodeType === undefined) return;
              const cursorPosition = screenToFlowPosition({ x: event.clientX, y: event.clientY });
              setDropPreview({
                type: draggedNodeType,
                position: { x: cursorPosition.x - 110, y: cursorPosition.y - 37 },
              });
            }}
            onNodeClick={(_event, node) => {
              if (
                editingConnections &&
                selectedNodeId !== undefined &&
                node.id !== selectedNodeId
              ) {
                pickConnection(node.id);
                return;
              }
              setSelectedEdgeId(undefined);
              setSelectedNodeId(node.id);
              setEditingConnections(false);
              setPreviewNodeId(undefined);
              onShowSourceChange(false);
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              setSelectedEdgeId(undefined);
              startConnectionPicking(node.id);
            }}
            onEdgeClick={(_event, edge) => {
              if (edge.id === "connection-preview") return;
              setSelectedNodeId(undefined);
              setSelectedEdgeId(edge.id);
              setEditingConnections(false);
              setPreviewNodeId(undefined);
            }}
            onPaneClick={(event) => {
              if (placementNodeType !== undefined) {
                const cursorPosition = screenToFlowPosition({ x: event.clientX, y: event.clientY });
                placeNode(placementNodeType, {
                  x: cursorPosition.x - 110,
                  y: cursorPosition.y - 37,
                });
                setPlacementNodeType(undefined);
                setDropPreview(undefined);
                return;
              }
              setSelectedNodeId(undefined);
              setSelectedEdgeId(undefined);
              setEditingConnections(false);
              setPreviewNodeId(undefined);
            }}
            fitView
            minZoom={0.25}
            maxZoom={2}
          >
            <Background color="#d4d4d4" gap={24} size={1} variant={BackgroundVariant.Dots} />
            <Controls showFitView={false} showInteractive={false}>
              <ControlButton
                aria-label="Center workflow"
                title="Center workflow"
                onClick={() => void fitView({ duration: 300, padding: 0.2 })}
              >
                <span aria-hidden="true">⌾</span>
              </ControlButton>
            </Controls>
            {editingConnections && selectedNode !== undefined && (
              <ReactFlowPanel position="top-center">
                <div className="connection-picking-hint">
                  Pick the next block after <strong>{selectedNode.data.label}</strong>
                </div>
              </ReactFlowPanel>
            )}
          </ReactFlow>
        )}
        <div className="history-controls">
          <button type="button" onClick={onUndo} disabled={!canUndo} title="Undo last change">
            Undo
          </button>
          <button type="button" onClick={onRedo} disabled={!canRedo} title="Redo last change">
            Redo
          </button>
        </div>
        {undoToast !== undefined && (
          <div className="undo-toast" role="status" key={undoToast.id}>
            <span>{undoToast.message}</span>
            <button
              type="button"
              onClick={() => {
                onUndo();
                setUndoToast(undefined);
              }}
            >
              Undo
            </button>
          </div>
        )}
      </section>

      <aside className="source panel">
        <div className="right-tabs" role="tablist" aria-label="Right panel">
          <button
            className={showAssistant === false ? "is-active" : ""}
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
        <div hidden={!showAssistant}>
          <WorkflowChat source={source} onSourceChange={onSourceChange} />
        </div>
        {showAssistant ? null : !showSource &&
          document !== undefined &&
          selectedNode !== undefined ? (
          <div className="node-settings">
            <div className="node-settings__header">
              <h2>{selectedNode.data.label}</h2>
              <p>{getNodeEditorDescription(selectedNode)}</p>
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
                  className={`run-button run-button--${triggerState}`}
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
              <p className="setting-help">Uses built-in demo issues. No Jira connection is made.</p>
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
                {selectedNode.type === "connector" && (
                  <SettingField label="Type">
                    <SettingDropdown
                      value={selectedNode.data.connectorType}
                      options={[
                        { value: "ai-transform", label: "AI Transform" },
                        { value: "query-logs", label: "Query Datadog" },
                      ]}
                      onChange={(value) => updateSelectedNode("connectorType", value)}
                    />
                  </SettingField>
                )}
                {selectedModel !== undefined && (
                  <SettingField label="Model">
                    <SettingDropdown
                      value={selectedModel}
                      options={[
                        {
                          value: AI_GATEWAY_AUTO_MODEL,
                          label: modelDisplayName(AI_GATEWAY_AUTO_MODEL),
                        },
                        ...(AI_MODELS.includes(selectedModel as (typeof AI_MODELS)[number]) ||
                        selectedModel === AI_GATEWAY_AUTO_MODEL
                          ? []
                          : [{ value: selectedModel, label: selectedModel }]),
                        ...AI_MODELS.map((model) => ({
                          value: model,
                          label: modelDisplayName(model),
                        })),
                      ]}
                      onChange={(value) => updateSelectedNode("model", value)}
                    />
                  </SettingField>
                )}
                {selectedPrompt !== undefined && (
                  <SettingField label="Prompt">
                    <textarea
                      rows={7}
                      value={selectedPrompt}
                      onChange={(event) => updateSelectedNode("prompt", event.target.value)}
                    />
                  </SettingField>
                )}
                {selectedNode.type === "decider" && (
                  <SettingField label="Notes">
                    <textarea
                      rows={3}
                      value={selectedNode.data.description}
                      onChange={(event) => updateSelectedNode("description", event.target.value)}
                    />
                  </SettingField>
                )}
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
            <button className="delete-button" type="button" onClick={confirmDeleteSelectedNode}>
              {deleteConfirmationNodeId === selectedNode.id ? "Confirm delete" : "Delete this step"}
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
            <div className="source__actions">
              <p className="panel__hint">Edit the document directly or use the canvas.</p>
              <button
                className={`source__upload-button source__upload-button--${registryUpload}`}
                disabled={!Result.isSuccess(parsed) || registryUpload === "uploading"}
                type="button"
                onClick={() => void uploadToRegistry()}
              >
                {registryUpload === "uploading"
                  ? "Uploading..."
                  : registryUpload === "uploaded"
                    ? "Uploaded"
                    : registryUpload === "error"
                      ? "Retry upload"
                      : "Upload to R2"}
              </button>
            </div>
            <textarea
              aria-label="Workflow JSONC source"
              className="source__editor"
              spellCheck={false}
              value={source}
              onChange={(event) => onSourceChange(event.target.value, "source")}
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
  readonly actions?: ReadonlyArray<{
    readonly id: string;
    readonly invocation: number;
    readonly nodeId: string;
    readonly nodeType: string;
    readonly label: string;
    readonly status: "queued" | "running" | "completed" | "failed";
    readonly startedAt?: string;
    readonly completedAt?: string;
    readonly error?: string;
    readonly logs?: ReadonlyArray<
      | { readonly type: "message"; readonly message: string }
      | { readonly type: "error"; readonly message: string }
      | { readonly type: "ai-chat"; readonly role: "user" | "assistant"; readonly content: string }
      | { readonly type: "decision"; readonly nextInstanceId: string }
    >;
  }>;
};

function ActionTimeline({
  actions,
  compact = false,
  selectedActionId,
  onSelect,
}: {
  readonly actions: WorkflowInstance["actions"];
  readonly compact?: boolean;
  readonly selectedActionId?: string | undefined;
  readonly onSelect?: (actionId: string) => void;
}) {
  if (!actions?.length) return <p className="action-history__empty">No steps have run yet.</p>;
  return (
    <ol className={compact ? "action-timeline action-timeline--compact" : "action-timeline"}>
      {actions.map((action) => (
        <li
          className={`action-card action-card--${action.status}${selectedActionId === action.id ? " is-selected" : ""}${onSelect === undefined ? "" : " is-clickable"}`}
          key={action.id}
          onClick={onSelect === undefined ? undefined : () => onSelect(action.id)}
        >
          <span>#{action.invocation + 1}</span>
          <strong>{action.label}</strong>
          <small>
            {action.nodeType} · {action.nodeId}
          </small>
          <b>{action.status}</b>
          {action.error !== undefined && <em>{action.error}</em>}
        </li>
      ))}
    </ol>
  );
}

function InstancesPage() {
  const [instances, setInstances] = useState<ReadonlyArray<WorkflowInstance>>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [selectedActionId, setSelectedActionId] = useState<string>();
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
  const selectedAction = selected?.actions?.find(({ id }) => id === selectedActionId);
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
              <div className="instance-row" key={instance.id}>
                <button
                  className="instance-row__summary"
                  type="button"
                  onClick={() => {
                    setSelectedId(instance.id);
                    setSelectedActionId(undefined);
                  }}
                >
                  <i className={`status-dot status-dot--${instance.status}`} />
                  <span className="instance-row__identity">
                    <strong>{instance.id}</strong>
                    <small>{new Date(instance.createdAt).toLocaleString()}</small>
                  </span>
                  <b>{instance.status}</b>
                </button>
                <div className="instance-row__actions">
                  <ActionTimeline
                    actions={instance.actions}
                    compact
                    selectedActionId={instance.id === selectedId ? selectedActionId : undefined}
                    onSelect={(actionId) => {
                      setSelectedId(instance.id);
                      setSelectedActionId(actionId);
                    }}
                  />
                </div>
              </div>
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
            <span>{selectedActionId === undefined ? "Instance" : "Node logs"}</span>
            <h2>
              {selectedActionId === undefined
                ? selected.id
                : (selectedAction?.label ?? selectedActionId)}
            </h2>
            {selectedActionId !== undefined && (
              <button
                className="instance-detail__back"
                type="button"
                onClick={() => setSelectedActionId(undefined)}
              >
                ← Instance overview
              </button>
            )}
            {selectedActionId === undefined ? (
              <>
                <dl>
                  <dt>Status</dt>
                  <dd>{selected.status}</dd>
                  <dt>Started</dt>
                  <dd>{new Date(selected.createdAt).toLocaleString()}</dd>
                  <dt>Current activity</dt>
                  <dd>
                    {selected.actions?.findLast(({ status }) => status === "running")?.label ??
                      (selected.status === "running" ? "Preparing next step" : "No active step")}
                  </dd>
                </dl>
                {(selected.output !== undefined || selected.error !== undefined) && (
                  <pre>{JSON.stringify(selected.output ?? selected.error, null, 2)}</pre>
                )}
              </>
            ) : selectedAction?.logs?.length ? (
              <div className="node-chat-history">
                {selectedAction.logs.map((log, index) =>
                  log.type === "ai-chat" ? (
                    <article
                      className={`node-chat-message node-chat-message--${log.role}`}
                      key={`${selectedAction.id}:${index}`}
                    >
                      <small>
                        {log.role === "user" ? "Prompt" : "Response"} · run #
                        {selectedAction.invocation + 1}
                      </small>
                      <pre>{log.content}</pre>
                    </article>
                  ) : (
                    <article
                      className={`node-log-entry node-log-entry--${log.type}`}
                      key={`${selectedAction.id}:${index}`}
                    >
                      <small>
                        {log.type} · run #{selectedAction.invocation + 1}
                      </small>
                      <strong>
                        {log.type === "decision" ? `Selected ${log.nextInstanceId}` : log.message}
                      </strong>
                    </article>
                  ),
                )}
              </div>
            ) : (
              <p className="node-chat-empty">
                {selectedAction?.nodeType === "connector" || selectedAction?.nodeType === "decider"
                  ? "No logs were recorded for this run. New runs will include them."
                  : "This node does not emit connector logs."}
              </p>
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
  const [selectedFilePath, setSelectedFilePath] = useState<string>();
  const selected = sites.find(({ id }) => id === selectedId);
  const selectedFile =
    selected?.site.files.find(({ path }) => path === selectedFilePath) ?? selected?.site.files[0];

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
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSelectedId(id);
                  setSelectedFilePath(undefined);
                }}
              >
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
                  <li key={path}>
                    <button
                      className={selectedFile?.path === path ? "is-active" : ""}
                      type="button"
                      aria-pressed={selectedFile?.path === path}
                      onClick={() => setSelectedFilePath(path)}
                    >
                      {path}
                    </button>
                  </li>
                ))}
              </ul>
              {selectedFile === undefined ? (
                <p>This site has no source files.</p>
              ) : (
                <div className="site-source">
                  <span>{selectedFile.path}</span>
                  <pre>
                    <code>{selectedFile.content}</code>
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}
      </aside>
    </main>
  );
}

const HISTORY_LIMIT = 100;
const HISTORY_GROUP_INTERVAL_MS = 750;

export type WorkflowHistory = {
  readonly past: ReadonlyArray<string>;
  readonly present: string;
  readonly future: ReadonlyArray<string>;
  readonly lastGroup: string | undefined;
  readonly lastChangeAt: number;
};

export type WorkflowHistoryAction =
  | {
      readonly type: "commit";
      readonly source: string;
      readonly group: string | undefined;
      readonly at: number;
    }
  | { readonly type: "hydrate"; readonly source: string }
  | { readonly type: "undo" }
  | { readonly type: "redo" };

export function workflowHistoryReducer(
  history: WorkflowHistory,
  action: WorkflowHistoryAction,
): WorkflowHistory {
  switch (action.type) {
    case "commit": {
      if (action.source === history.present) return history;
      const continuesGroup =
        action.group !== undefined &&
        action.group === history.lastGroup &&
        action.at - history.lastChangeAt <= HISTORY_GROUP_INTERVAL_MS;
      return {
        past: continuesGroup
          ? history.past
          : [...history.past, history.present].slice(-HISTORY_LIMIT),
        present: action.source,
        future: [],
        lastGroup: action.group,
        lastChangeAt: action.at,
      };
    }
    case "hydrate":
      return {
        past: [],
        present: action.source,
        future: [],
        lastGroup: undefined,
        lastChangeAt: 0,
      };
    case "undo": {
      const previous = history.past.at(-1);
      if (previous === undefined) return history;
      return {
        past: history.past.slice(0, -1),
        present: previous,
        future: [history.present, ...history.future],
        lastGroup: undefined,
        lastChangeAt: 0,
      };
    }
    case "redo": {
      const next = history.future[0];
      if (next === undefined) return history;
      return {
        past: [...history.past, history.present].slice(-HISTORY_LIMIT),
        present: next,
        future: history.future.slice(1),
        lastGroup: undefined,
        lastChangeAt: 0,
      };
    }
  }
}

type AdminState = "loading" | "authorized" | "unauthorized" | "error";
type AdminIdentity = { readonly email: string; readonly accessEnforced: boolean };

/** Admin-only area gated by Cloudflare Access (Zero Trust). */
function AdminPage() {
  const [state, setState] = useState<AdminState>("loading");
  const [identity, setIdentity] = useState<AdminIdentity>();

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch("/api/admin/whoami");
        if (!active) return;
        if (response.status === 401 || response.status === 403) {
          setState("unauthorized");
          return;
        }
        if (!response.ok) {
          setState("error");
          return;
        }
        setIdentity((await response.json()) as AdminIdentity);
        setState("authorized");
      } catch {
        if (active) setState("error");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="instances-page admin-page">
      <section className="instances-list">
        <div className="instances-heading">
          <div>
            <span>Zero Trust</span>
            <h1>Admin</h1>
          </div>
          <strong>
            {state === "authorized"
              ? identity?.accessEnforced
                ? "Access enforced"
                : "Access not configured"
              : "Restricted"}
          </strong>
        </div>
        {state === "loading" ? (
          <p className="instances-empty">Checking Cloudflare Access…</p>
        ) : state === "unauthorized" ? (
          <p className="instances-empty">
            This area is protected by Cloudflare Access. Sign in through your organization to
            continue.
          </p>
        ) : state === "error" ? (
          <p className="instances-empty">The admin service is unavailable.</p>
        ) : (
          <div className="instance-rows">
            <div className="admin-card">
              <span>Signed in as</span>
              <strong>{identity?.email === "" ? "Unknown identity" : identity?.email}</strong>
            </div>
            {identity?.accessEnforced === false && (
              <p className="instances-empty">
                Access is not yet configured for this deployment, so this area is open. Set
                ACCESS_TEAM_DOMAIN and ACCESS_AUD and add an Access application to lock it down.
              </p>
            )}
          </div>
        )}
      </section>
      <aside className="instance-detail">
        <div className="instance-detail__content">
          <span>Protected area</span>
          <h2>Operations</h2>
          <dl>
            <dt>Public site</dt>
            <dd>Unaffected — the builder stays open to everyone.</dd>
            <dt>This page</dt>
            <dd>Gated by Cloudflare Access at /admin.</dd>
          </dl>
        </div>
      </aside>
    </main>
  );
}

type Page = "builder" | "instances" | "sites" | "admin";

function pageFromPath(pathname: string): Page {
  return pathname === "/admin" || pathname.startsWith("/admin/") ? "admin" : "builder";
}

/** Render the JSONC-backed workflow builder. */
export function App() {
  const [history, dispatchHistory] = useReducer(workflowHistoryReducer, {
    past: [],
    present: INITIAL_WORKFLOW_SOURCE,
    future: [],
    lastGroup: undefined,
    lastChangeAt: 0,
  });
  const [showSource, setShowSource] = useState(false);
  const [showAssistant, setShowAssistant] = useState(false);
  const [persistenceState, setPersistenceState] = useState<PersistenceState>("loading");
  const [isHydrated, setIsHydrated] = useState(false);
  const [page, setPage] = useState<Page>(() =>
    typeof window === "undefined" ? "builder" : pageFromPath(window.location.pathname),
  );
  const [triggerState, setTriggerState] = useState<"idle" | "starting" | "started" | "error">(
    "idle",
  );
  const hasLocalChanges = useRef(false);
  const source = history.present;

  const setSource = useCallback((nextSource: string, group?: string) => {
    hasLocalChanges.current = true;
    dispatchHistory({ type: "commit", source: nextSource, group, at: Date.now() });
  }, []);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string>();
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);
  const turnstileTokenRef = useRef<string | null>(null);

  const handleTurnstileToken = useCallback((token?: string) => {
    turnstileTokenRef.current = token ?? null;
  }, []);

  const navigate = useCallback((next: Page) => {
    const path = next === "admin" ? "/admin" : "/";
    if (window.location.pathname !== path) window.history.pushState({}, "", path);
    setPage(next);
  }, []);

  useEffect(() => {
    const onPopState = () => setPage(pageFromPath(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    void fetchTurnstileSiteKey().then((key) => setTurnstileSiteKey(key));
  }, []);

  const triggerWorkflow = useCallback(
    async (payloadSource: string) => {
      setTriggerState("starting");
      try {
        const payload: unknown = JSON.parse(payloadSource);
        await Effect.runPromise(saveBrowserWorkflow(source));
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        const token = turnstileTokenRef.current;
        if (token) headers["cf-turnstile-response"] = token;
        const response = await fetch("/api/workflows", {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        if (!response.ok) throw new Error("Workflow did not start");
        setTriggerState("started");
        window.setTimeout(() => setTriggerState("idle"), 2_000);
      } catch {
        setTriggerState("error");
      } finally {
        // Turnstile tokens are single-use; request a fresh challenge after a run.
        setTurnstileResetNonce((nonce) => nonce + 1);
      }
    },
    [source],
  );

  useEffect(() => {
    let active = true;
    void Effect.runPromise(Effect.result(loadBrowserWorkflow())).then((result) => {
      if (!active) return;
      if (Result.isSuccess(result) && result.success !== undefined && !hasLocalChanges.current) {
        dispatchHistory({ type: "hydrate", source: result.success });
      }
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
          <img className="brand__mark" src={faviconUrl} alt="" />
          <strong>Cascade</strong>
          <span className="badge">Workflow Builder</span>
          <nav className="topnav" aria-label="Primary">
            <button
              className={`has-tooltip${page === "builder" ? " is-active" : ""}`}
              aria-describedby="topbar-hint-builder"
              type="button"
              onClick={() => navigate("builder")}
            >
              Builder
              <span className="ui-tooltip" id="topbar-hint-builder" role="tooltip">
                Build and configure workflow steps
              </span>
            </button>
            <button
              className={`has-tooltip${page === "instances" ? " is-active" : ""}`}
              aria-describedby="topbar-hint-instances"
              type="button"
              onClick={() => navigate("instances")}
            >
              Instances
              <span className="ui-tooltip" id="topbar-hint-instances" role="tooltip">
                Monitor workflow runs and results
              </span>
            </button>
            <button
              className={`has-tooltip${page === "sites" ? " is-active" : ""}`}
              aria-describedby="topbar-hint-sites"
              type="button"
              onClick={() => navigate("sites")}
            >
              Sites
              <span className="ui-tooltip" id="topbar-hint-sites" role="tooltip">
                Preview sites generated by workflows
              </span>
            </button>
            <button
              className={page === "admin" ? "is-active" : ""}
              type="button"
              onClick={() => navigate("admin")}
            >
              Admin
            </button>
          </nav>
        </div>
        {page === "builder" && (
          <div className="topbar__actions">
            <span className={`save-status save-status--${persistenceState}`}>
              {persistenceState === "loading"
                ? "Loading browser workflow…"
                : persistenceState === "saving"
                  ? "Saving to Durable Object…"
                  : persistenceState === "error"
                    ? "Durable Object unavailable"
                    : "Saved for this browser"}
            </span>
            <button
              className="has-tooltip"
              aria-describedby="topbar-hint-source"
              type="button"
              onClick={() => {
                setShowAssistant(false);
                setShowSource((visible) => !visible);
              }}
            >
              {showSource ? "Close source" : "Source"}
              <span className="ui-tooltip" id="topbar-hint-source" role="tooltip">
                View and edit the workflow JSONC
              </span>
            </button>
            <button
              className="has-tooltip"
              aria-describedby="topbar-hint-reset"
              type="button"
              onClick={() => setSource(INITIAL_WORKFLOW_SOURCE)}
            >
              Reset canvas
              <span className="ui-tooltip" id="topbar-hint-reset" role="tooltip">
                Restore the default workflow
              </span>
            </button>
          </div>
        )}
      </header>
      {page === "instances" ? (
        <InstancesPage />
      ) : page === "sites" ? (
        <SitesPage source={source} />
      ) : page === "admin" ? (
        <AdminPage />
      ) : (
        <ReactFlowProvider>
          <WorkflowEditor
            source={source}
            canUndo={history.past.length > 0}
            canRedo={history.future.length > 0}
            onSourceChange={setSource}
            onUndo={() => dispatchHistory({ type: "undo" })}
            onRedo={() => dispatchHistory({ type: "redo" })}
            showSource={showSource}
            onShowSourceChange={setShowSource}
            onTrigger={triggerWorkflow}
            triggerState={triggerState}
            showAssistant={showAssistant}
            onShowAssistantChange={setShowAssistant}
            turnstileSiteKey={turnstileSiteKey}
            onTurnstileToken={handleTurnstileToken}
            turnstileResetNonce={turnstileResetNonce}
          />
        </ReactFlowProvider>
      )}
    </div>
  );
}
