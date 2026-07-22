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
  Position,
  ReactFlow,
  ReactFlowProvider,
  StraightEdge,
  useNodes,
  useReactFlow,
  type EdgeProps,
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
import { renderSitePreview } from "./site-preview.ts";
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
    label: "AI Connector",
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

const ObstacleAvoidingEdge = createSmartEdge("straight", { gridRatio: 10, nodePadding: 16 });

function segmentIntersectsNode(
  source: { readonly x: number; readonly y: number },
  target: { readonly x: number; readonly y: number },
  node: FlowNode,
): boolean {
  const width = node.measured?.width ?? node.width ?? 0;
  const height = node.measured?.height ?? node.height ?? 0;
  if (width === 0 || height === 0) return false;
  const padding = 16;
  const bounds = {
    left: node.position.x - padding,
    right: node.position.x + width + padding,
    top: node.position.y - padding,
    bottom: node.position.y + height + padding,
  };
  let entry = 0;
  let exit = 1;

  for (const [start, delta, minimum, maximum] of [
    [source.x, target.x - source.x, bounds.left, bounds.right],
    [source.y, target.y - source.y, bounds.top, bounds.bottom],
  ] as const) {
    if (delta === 0) {
      if (start < minimum || start > maximum) return false;
      continue;
    }
    const first = (minimum - start) / delta;
    const second = (maximum - start) / delta;
    entry = Math.max(entry, Math.min(first, second));
    exit = Math.min(exit, Math.max(first, second));
    if (entry > exit) return false;
  }
  return true;
}

function WorkflowCanvasEdge(props: EdgeProps) {
  const nodes = useNodes<FlowNode>();
  const sourceNode = nodes.find(({ id }) => id === props.source);
  const targetNode = nodes.find(({ id }) => id === props.target);
  const sourceWidth = sourceNode?.measured?.width ?? sourceNode?.width;
  const sourceHeight = sourceNode?.measured?.height ?? sourceNode?.height;
  const targetWidth = targetNode?.measured?.width ?? targetNode?.width;
  const targetHeight = targetNode?.measured?.height ?? targetNode?.height;
  let sourceX = props.sourceX;
  let sourceY = props.sourceY;
  let targetX = props.targetX;
  let targetY = props.targetY;
  let sourcePosition = props.sourcePosition;
  let targetPosition = props.targetPosition;
  if (
    sourceNode !== undefined &&
    targetNode !== undefined &&
    sourceWidth !== undefined &&
    sourceHeight !== undefined &&
    targetWidth !== undefined &&
    targetHeight !== undefined
  ) {
    const sourceCenter = {
      x: sourceNode.position.x + sourceWidth / 2,
      y: sourceNode.position.y + sourceHeight / 2,
    };
    const targetCenter = {
      x: targetNode.position.x + targetWidth / 2,
      y: targetNode.position.y + targetHeight / 2,
    };
    const horizontal =
      Math.abs(targetCenter.x - sourceCenter.x) > Math.abs(targetCenter.y - sourceCenter.y) * 1.5;
    if (horizontal) {
      sourceY = sourceCenter.y;
      targetY = targetCenter.y;
      if (targetCenter.x > sourceCenter.x) {
        sourceX = sourceNode.position.x + sourceWidth;
        targetX = targetNode.position.x - 6;
        sourcePosition = Position.Right;
        targetPosition = Position.Left;
      } else {
        sourceX = sourceNode.position.x;
        targetX = targetNode.position.x + targetWidth + 6;
        sourcePosition = Position.Left;
        targetPosition = Position.Right;
      }
    } else {
      sourceX = sourceCenter.x;
      targetX = targetCenter.x;
      if (targetCenter.y > sourceCenter.y) {
        sourceY = sourceNode.position.y + sourceHeight;
        targetY = targetNode.position.y - 6;
        sourcePosition = Position.Bottom;
        targetPosition = Position.Top;
      } else {
        sourceY = sourceNode.position.y;
        targetY = targetNode.position.y + targetHeight + 6;
        sourcePosition = Position.Top;
        targetPosition = Position.Bottom;
      }
    }
  }
  const endpoints = { sourceX, sourceY, targetX, targetY };
  const blocked = nodes.some(
    (node) =>
      node.id !== props.source &&
      node.id !== props.target &&
      segmentIntersectsNode(
        { x: endpoints.sourceX, y: endpoints.sourceY },
        { x: endpoints.targetX, y: endpoints.targetY },
        node,
      ),
  );
  const edgeProps = { ...props, ...endpoints, sourcePosition, targetPosition };
  return blocked ? (
    <ObstacleAvoidingEdge
      {...edgeProps}
      data={edgeProps.data ?? {}}
      type={edgeProps.type ?? "smart"}
    />
  ) : (
    <StraightEdge {...edgeProps} />
  );
}

const EDGE_TYPES = { smart: WorkflowCanvasEdge } as const;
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
}: WorkflowEditorProps) {
  const parsed = useMemo(() => parseWorkflowDocument(source), [source]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const [editingConnections, setEditingConnections] = useState(false);
  const [previewNodeId, setPreviewNodeId] = useState<string>();
  const [registryUpload, setRegistryUpload] = useState<"idle" | "uploading" | "uploaded" | "error">(
    "idle",
  );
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
    (nextDocument: WorkflowDocument, historyGroup?: string) =>
      onSourceChange(serializeWorkflowDocument(nextDocument), historyGroup),
    [onSourceChange],
  );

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
      setEditingConnections(true);
      onShowSourceChange(false);
    },
    [document, onShowSourceChange, screenToFlowPosition, updateDocument],
  );

  const updateSelectedNode = useCallback(
    (field: string, value: string | boolean) => {
      if (document === undefined || selectedNode === undefined) return;
      updateDocument(
        {
          ...document,
          nodes: document.nodes.map((node) =>
            node.id === selectedNode.id
              ? field === "label" || field === "description"
                ? updateWorkflowNodeText(node, field, String(value))
                : updateWorkflowNodeDetail(node, field, value)
              : node,
          ),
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
    setSelectedNodeId(undefined);
  }, [document, selectedNode, updateDocument]);

  useEffect(() => {
    if (selectedNodeId === undefined) return;
    const deleteOnKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input, textarea, select"))
      )
        return;
      event.preventDefault();
      deleteSelectedNode();
    };
    globalThis.document.addEventListener("keydown", deleteOnKeyDown);
    return () => globalThis.document.removeEventListener("keydown", deleteOnKeyDown);
  }, [deleteSelectedNode, selectedNodeId]);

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
    },
    [document, selectedNode, updateDocument],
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
      }
      setPreviewNodeId(undefined);
      setEditingConnections(false);
    },
    [document, selectedNode, updateDocument],
  );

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

  return (
    <div className="builder">
      <aside className="palette panel">
        <div className="panel__heading">
          <h2>Steps</h2>
        </div>
        <p className="panel__description">
          Build AI-powered workflows that turn your inputs into useful, automated results.
        </p>
        <p className="panel__hint">Drag a step onto the canvas.</p>
        <div className="palette__items">
          {PALETTE.map((item) => (
            <button
              className="palette-item"
              draggable
              key={item.type}
              aria-describedby={
                item.description === undefined ? undefined : `palette-hint-${item.type}`
              }
              onDragStart={(event) => {
                event.dataTransfer.setData("application/workflow-step", item.type);
                event.dataTransfer.effectAllowed = "move";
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

      <section className="canvas" aria-label="Workflow canvas">
        {document === undefined ? (
          <div className="canvas-error">
            <strong>Canvas paused</strong>
            <span>Fix the JSONC source to continue editing visually.</span>
          </div>
        ) : (
          <ReactFlow<FlowNode, WorkflowEdge>
            className={editingConnections ? "is-picking-connection" : undefined}
            nodes={flowNodes}
            edges={canvasEdges}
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
              if (
                editingConnections &&
                selectedNodeId !== undefined &&
                node.id !== selectedNodeId
              ) {
                pickConnection(node.id);
                return;
              }
              setSelectedNodeId(node.id);
              setEditingConnections(false);
              setPreviewNodeId(undefined);
              onShowSourceChange(false);
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              setSelectedNodeId(node.id);
              setPreviewNodeId(undefined);
              setEditingConnections(true);
              onShowAssistantChange(false);
              onShowSourceChange(false);
            }}
            onNodeMouseEnter={(_event, node) => {
              if (editingConnections && node.id !== selectedNodeId) setPreviewNodeId(node.id);
            }}
            onNodeMouseLeave={(_event, node) => {
              if (previewNodeId === node.id) setPreviewNodeId(undefined);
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
                    { value: "jira", label: "Demo issues" },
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
            <div className="source__actions">
              <p className="panel__hint">Edit the document directly or use the canvas.</p>
              <button
                className="source__upload-button"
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
    readonly aiMessages?: ReadonlyArray<{
      readonly role: "user" | "assistant";
      readonly content: string;
    }>;
  }>;
};

function ActionTimeline({
  actions,
  compact = false,
  selectedNodeId,
  onSelect,
}: {
  readonly actions: WorkflowInstance["actions"];
  readonly compact?: boolean;
  readonly selectedNodeId?: string | undefined;
  readonly onSelect?: (nodeId: string) => void;
}) {
  if (!actions?.length) return <p className="action-history__empty">No steps have run yet.</p>;
  return (
    <ol className={compact ? "action-timeline action-timeline--compact" : "action-timeline"}>
      {actions.map((action) => (
        <li
          className={`action-card action-card--${action.status}${selectedNodeId === action.nodeId ? " is-selected" : ""}${onSelect === undefined ? "" : " is-clickable"}`}
          key={action.id}
          onClick={onSelect === undefined ? undefined : () => onSelect(action.nodeId)}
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
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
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
  const selectedNodeActions = selected?.actions?.filter(({ nodeId }) => nodeId === selectedNodeId);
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
                    setSelectedNodeId(undefined);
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
                    selectedNodeId={instance.id === selectedId ? selectedNodeId : undefined}
                    onSelect={(nodeId) => {
                      setSelectedId(instance.id);
                      setSelectedNodeId(nodeId);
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
            <span>{selectedNodeId === undefined ? "Instance" : "AI chat history"}</span>
            <h2>
              {selectedNodeId === undefined
                ? selected.id
                : (selectedNodeActions?.[0]?.label ?? selectedNodeId)}
            </h2>
            {selectedNodeId !== undefined && (
              <button
                className="instance-detail__back"
                type="button"
                onClick={() => setSelectedNodeId(undefined)}
              >
                ← Instance overview
              </button>
            )}
            {selectedNodeId === undefined ? (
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
            ) : selectedNodeActions?.some(({ aiMessages }) => aiMessages?.length) ? (
              <div className="node-chat-history">
                {selectedNodeActions.map((action) =>
                  action.aiMessages?.map((message, index) => (
                    <article
                      className={`node-chat-message node-chat-message--${message.role}`}
                      key={`${action.id}:${index}`}
                    >
                      <small>
                        {message.role === "user" ? "Prompt" : "Response"} · run #
                        {action.invocation + 1}
                      </small>
                      <pre>{message.content}</pre>
                    </article>
                  )),
                )}
              </div>
            ) : (
              <p className="node-chat-empty">
                {selectedNodeActions?.[0]?.nodeType === "connector" ||
                selectedNodeActions?.[0]?.nodeType === "decider"
                  ? "No AI messages were recorded for this run. New runs will include them."
                  : "This node does not make an AI request."}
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
  const [page, setPage] = useState<"builder" | "instances" | "sites">("builder");
  const [triggerState, setTriggerState] = useState<"idle" | "starting" | "started" | "error">(
    "idle",
  );
  const hasLocalChanges = useRef(false);
  const source = history.present;

  const setSource = useCallback((nextSource: string, group?: string) => {
    hasLocalChanges.current = true;
    dispatchHistory({ type: "commit", source: nextSource, group, at: Date.now() });
  }, []);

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
          <span className="brand__mark">C</span>
          <strong>Cascade</strong>
          <span className="badge">Workflow Builder</span>
          <nav className="topnav" aria-label="Primary">
            <button
              className={`has-tooltip${page === "builder" ? " is-active" : ""}`}
              aria-describedby="topbar-hint-builder"
              type="button"
              onClick={() => setPage("builder")}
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
              onClick={() => setPage("instances")}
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
              onClick={() => setPage("sites")}
            >
              Sites
              <span className="ui-tooltip" id="topbar-hint-sites" role="tooltip">
                Preview sites generated by workflows
              </span>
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
          />
        </ReactFlowProvider>
      )}
    </div>
  );
}
