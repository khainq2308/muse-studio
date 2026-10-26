import "@xyflow/react/dist/style.css";
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  type AriaLabelConfig,
  type Connection,
  type Edge,
  type IsValidConnection,
  type NodeTypes,
  type OnNodeDrag,
  type OnNodesChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  viewportForNodes,
  type AutoLayoutPlan,
  type WorkflowFlowEdge,
  type WorkflowFlowNode,
} from "@/features/workflow-canvas/components/flow-model";
import { WorkflowNode } from "@/features/workflow-canvas/components/workflow-node";
import { useThemeStore } from "@/lib/stores/theme-store";

const nodeTypes: NodeTypes = { workflowNode: WorkflowNode };
const MIN_ZOOM = 0.3;

const MOVE_DIRECTIONS = ["up", "down", "left", "right"] as const;

function isMoveDirection(value: string): value is (typeof MOVE_DIRECTIONS)[number] {
  return (MOVE_DIRECTIONS as readonly string[]).includes(value);
}

export interface CanvasSize {
  width: number;
  height: number;
}

interface WorkflowFlowCanvasProps {
  nodes: WorkflowFlowNode[];
  edges: WorkflowFlowEdge[];
  onNodesChange: OnNodesChange<WorkflowFlowNode>;
  onNodeSelect: (nodeId: string) => void;
  onNodeDragStop: OnNodeDrag<WorkflowFlowNode>;
  /** A port of one node was dragged onto a port of another (already passed `isValidConnection`). */
  onConnect: (connection: Connection) => void;
  isValidConnection: (connection: Connection | Edge) => boolean;
  onEdgeSelect: (edgeId: string) => void;
  /** Reports the canvas size so the page can choose a grid that fits it. */
  onSizeChange?: (size: CanvasSize) => void;
  /** Changing this key re-frames the viewport (new workflow or re-gridded layout). */
  viewportKey: string;
  viewportMode: AutoLayoutPlan["mode"];
}

/**
 * Editable topology: nodes move, ports connect by dragging from an output handle to an input
 * handle, and clicking an edge selects it. Nothing is deleted from the keyboard here: deleting a
 * node or an edge goes through a confirmation in the inspector.
 */
export function WorkflowFlowCanvas({
  nodes,
  edges,
  onNodesChange,
  onNodeSelect,
  onNodeDragStop,
  onConnect,
  isValidConnection,
  onEdgeSelect,
  onSizeChange,
  viewportKey,
  viewportMode,
}: WorkflowFlowCanvasProps) {
  const { t } = useTranslation("workflow-canvas");
  const theme = useThemeStore((state) => state.resolved);
  // React Flow's own control and keyboard labels, localized; nodes are movable, never key-deleted.
  const ariaLabelConfig = useMemo<Partial<AriaLabelConfig>>(
    () => ({
      "node.a11yDescription.default": t("canvas.nodeDescription"),
      "node.a11yDescription.keyboardDisabled": t("canvas.nodeDescription"),
      "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }) =>
        t("canvas.nodeMoved", {
          direction: isMoveDirection(direction) ? t(`canvas.directions.${direction}`) : direction,
          x,
          y,
        }),
      "controls.ariaLabel": t("canvas.controls"),
      "controls.zoomIn.ariaLabel": t("canvas.zoomIn"),
      "controls.zoomOut.ariaLabel": t("canvas.zoomOut"),
      "controls.fitView.ariaLabel": t("canvas.fitView"),
      "handle.ariaLabel": t("canvas.handle"),
    }),
    [t],
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const nodesRef = useRef(nodes);
  const onSizeChangeRef = useRef(onSizeChange);
  const [instance, setInstance] = useState<ReactFlowInstance<
    WorkflowFlowNode,
    WorkflowFlowEdge
  > | null>(null);

  useLayoutEffect(() => {
    nodesRef.current = nodes;
    onSizeChangeRef.current = onSizeChange;
  });

  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        onSizeChangeRef.current?.({ width: rect.width, height: rect.height });
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Frame the graph ourselves: React Flow's fitView centers it, which leaves nodes unreadably
  // small (or cut off at both ends) on narrow canvases; `top` mode anchors the first row instead.
  useEffect(() => {
    const element = containerRef.current;
    if (!instance || !element) return;
    const frame = requestAnimationFrame(() => {
      const viewport = viewportForNodes(
        nodesRef.current,
        element.clientWidth,
        element.clientHeight,
        viewportMode,
        MIN_ZOOM,
      );
      if (viewport) void instance.setViewport(viewport);
    });
    return () => cancelAnimationFrame(frame);
  }, [instance, viewportKey, viewportMode]);

  return (
    <div
      ref={containerRef}
      aria-label={t("canvas.ariaLabel")}
      role="region"
      className="h-[420px] overflow-hidden rounded-2xl border border-border bg-[var(--media-well)]/40 sm:h-[460px] lg:h-[500px]"
    >
      <ReactFlow<WorkflowFlowNode, WorkflowFlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_event, node) => onNodeSelect(node.id)}
        onNodeDragStop={onNodeDragStop}
        onConnect={onConnect}
        isValidConnection={isValidConnection as IsValidConnection<WorkflowFlowEdge>}
        onEdgeClick={(_event, edge) => onEdgeSelect(edge.id)}
        onInit={setInstance}
        nodesConnectable
        edgesFocusable={false}
        deleteKeyCode={null}
        fitView
        fitViewOptions={{ padding: 0.12, minZoom: MIN_ZOOM, maxZoom: 1 }}
        minZoom={MIN_ZOOM}
        maxZoom={1.5}
        colorMode={theme}
        ariaLabelConfig={ariaLabelConfig}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
        <Controls showInteractive={false} fitViewOptions={{ padding: 0.12, maxZoom: 1 }} />
      </ReactFlow>
    </div>
  );
}
