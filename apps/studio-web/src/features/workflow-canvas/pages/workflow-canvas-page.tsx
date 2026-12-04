import {
  useNodesState,
  type Connection,
  type Edge,
  type OnNodeDrag,
  type XYPosition,
} from "@xyflow/react";
import { GitBranch, Info, LoaderCircle, Play, Plus, Save, Sparkles, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import {
  savedWorkflow,
  useApproveWorkflowGate,
  useCancelWorkflowRun,
  useCreateWorkflow,
  useExecuteWorkflow,
  usePreflightWorkflowRun,
  useProjectWorkflow,
  useSaveWorkflowLayout,
  useUpdateWorkflowGraph,
  useWorkflowNodeTypes,
  useWorkflowRunHistory,
  type WorkflowCreateResponse,
  type WorkflowPreflightRequest,
  type WorkflowPreflightResponse,
  type WorkflowRunCancelResponse,
  type WorkflowRunRequest,
  type WorkflowTemplate,
} from "@/features/workflow-canvas/api";
import {
  buildFlowEdges,
  buildFlowNodes,
  gridPosition,
  hasCustomLayout,
  layoutFromNodes,
  planAutoLayout,
  regridFlowNodes,
  type AutoLayoutPlan,
  type NodeExecutionSummary,
  type WorkflowFlowNode,
} from "@/features/workflow-canvas/components/flow-model";
import { NodeInspector } from "@/features/workflow-canvas/components/node-inspector";
import { NodePalette } from "@/features/workflow-canvas/components/node-palette";
import {
  executorBadgeClass,
  executorLabel,
  nodeStateBadgeClass,
  nodeStateLabel,
} from "@/features/workflow-canvas/components/node-state";
import { QuotaConfirmDialog } from "@/features/workflow-canvas/components/quota-confirm-dialog";
import { RunDetailPanel } from "@/features/workflow-canvas/components/run-detail-panel";
import { RunHistoryPanel } from "@/features/workflow-canvas/components/run-history-panel";
import { TemplatePicker } from "@/features/workflow-canvas/components/template-picker";
import {
  WorkflowFlowCanvas,
  type CanvasSize,
} from "@/features/workflow-canvas/components/workflow-flow-canvas";
import {
  addNode,
  catalogByType,
  connectPorts,
  connectionProblem,
  edgesOfNode,
  nodePorts,
  removeEdge,
  removeNode,
  serializeGraph,
  updateNodeConfig,
  type ConnectionProblem,
  type PortConnection,
  type WorkflowGraph,
  type WorkflowNodeType,
} from "@/features/workflow-canvas/graph-edit";
import type { WorkflowNavigationTarget } from "@/features/workflow-canvas/search";
import { ApiError } from "@/lib/api/client";
import { actionErrorMessage, authErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";
import { compareNewestFirst } from "@/lib/time";
import { cn } from "@/lib/utils";

interface WorkflowCanvasPageProps {
  projectId: string;
  /**
   * Run shown on the canvas (`?run=` in the URL). Used when `onSelectedRunChange` is given;
   * otherwise the selection is local state. With no selection the newest run is shown.
   */
  selectedRunId?: string;
  onSelectedRunChange?: (runId: string | undefined) => void;
  /** Unsaved graph edits exist (the route guards leaving the stage while true). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Opens another stage of the project (Queue Monitor, a shot, Deliver). */
  onNavigate?: (target: WorkflowNavigationTarget) => void;
}

/** Run modes in menu order; labels and hints live in the `workflow-canvas` namespace. */
const RUN_MODES: readonly WorkflowRunRequest["run_mode"][] = [
  "dry_run",
  "from_here",
  "downstream",
  "full",
];

const DEFAULT_TEMPLATE: WorkflowTemplate = "production_v1";

/** Automatic grid layout state; `null` once the server layout is custom or the user dragged. */
interface AutoLayoutState extends AutoLayoutPlan {
  workflowId: string;
}

interface QueuedLayout {
  workflowId: string;
  layout: Record<string, XYPosition>;
}

interface PendingRun {
  request: WorkflowPreflightRequest;
  preflight: WorkflowPreflightResponse;
  /** The previous confirmation was rejected (409) and this preflight replaces it. */
  stale: boolean;
}

type PendingDelete = { kind: "node"; nodeId: string } | { kind: "edge"; edgeId: string };

type CancelNotice =
  { kind: "canceled"; result: WorkflowRunCancelResponse } | { kind: "alreadyFinished" };

/** 409 answers that mean "preflight again and ask the operator again" (ADR-017). */
function needsFreshConfirmation(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    (error.category === "quota_confirmation_stale" ||
      error.category === "quota_confirmation_required")
  );
}

function isAlreadyFinished(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.category === "workflow_run_already_finished"
  );
}

export function WorkflowCanvasPage({
  projectId,
  selectedRunId: controlledRunId,
  onSelectedRunChange,
  onDirtyChange,
  onNavigate,
}: WorkflowCanvasPageProps) {
  const { t } = useTranslation("workflow-canvas");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const workflowQuery = useProjectWorkflow(projectId);
  const nodeTypesQuery = useWorkflowNodeTypes();
  const createWorkflow = useCreateWorkflow(projectId);
  const saveLayout = useSaveWorkflowLayout(projectId);
  const updateGraph = useUpdateWorkflowGraph(projectId);
  const preflightRun = usePreflightWorkflowRun(projectId);
  const executeWorkflow = useExecuteWorkflow(projectId);
  const approveGate = useApproveWorkflowGate(projectId);
  const cancelRun = useCancelWorkflowRun(projectId);

  const [workflow, setWorkflow] = useState<WorkflowCreateResponse | null>(null);
  const [draft, setDraft] = useState<WorkflowGraph | null>(null);
  const [flowNodes, setFlowNodes, onFlowNodesChange] = useNodesState<WorkflowFlowNode>([]);
  // Plain-language defaults in the UI language ("Typed DAG … Merkle cache keys" meant nothing
  // to a director); the user can rename both before creating.
  const [workflowName, setWorkflowName] = useState(() => t("create.defaultName"));
  const [workflowDesc, setWorkflowDesc] = useState(() => t("create.defaultDescription"));
  const [template, setTemplate] = useState<WorkflowTemplate>(DEFAULT_TEMPLATE);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [runMode, setRunMode] = useState<WorkflowRunRequest["run_mode"]>("dry_run");
  const [forceRerun, setForceRerun] = useState(false);
  const [pendingRun, setPendingRun] = useState<PendingRun | null>(null);
  const [localRunId, setLocalRunId] = useState<string | undefined>(undefined);
  // Version number of the last successful layout save; the message is rendered from it.
  const [layoutSavedVersion, setLayoutSavedVersion] = useState<number | null>(null);
  const [graphSavedVersion, setGraphSavedVersion] = useState<number | null>(null);
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [editProblem, setEditProblem] = useState<ConnectionProblem | null>(null);
  const [pendingApprovalNodeId, setPendingApprovalNodeId] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelTasks, setCancelTasks] = useState(false);
  const [cancelNotice, setCancelNotice] = useState<CancelNotice | null>(null);
  const [autoLayout, setAutoLayout] = useState<AutoLayoutState | null>(null);
  const [viewportMode, setViewportMode] = useState<AutoLayoutPlan["mode"]>("fit");
  const [viewportRevision, setViewportRevision] = useState(0);

  // Layout saves are serialized: a drop during an in-flight PATCH queues only the latest layout,
  // so an older request can never overwrite a newer position on the server.
  const layoutInFlight = useRef(false);
  const queuedLayout = useRef<QueuedLayout | null>(null);
  const canvasSize = useRef<CanvasSize | null>(null);
  const runTrigger = useRef<HTMLElement | null>(null);
  // Synchronous guard: two clicks in the same frame both see the pre-render `runBusy`.
  const runRequestInFlight = useRef(false);

  const catalog = useMemo(() => catalogByType(nodeTypesQuery.data), [nodeTypesQuery.data]);
  const fetchedWorkflow = workflowQuery.data ?? null;
  const isNoWorkflowYet =
    workflowQuery.isError &&
    workflowQuery.error instanceof ApiError &&
    workflowQuery.error.status === 404;
  const dirty = draft !== null;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const showWorkflow = useCallback(
    (next: WorkflowCreateResponse) => {
      // A canvas that is already mounted will not report its size again, so reuse it.
      const plan = canvasSize.current
        ? planAutoLayout(next.nodes.length, canvasSize.current.width, canvasSize.current.height)
        : { columns: 3, mode: "fit" as const };
      const isAuto = !hasCustomLayout(next);
      setFlowNodes(buildFlowNodes(next, plan.columns));
      setAutoLayout(isAuto ? { workflowId: next.id, ...plan } : null);
      setViewportMode(isAuto ? plan.mode : "fit");
      setViewportRevision((revision) => revision + 1);
      setSelectedNodeId(next.nodes[0]?.node_id ?? null);
      setSelectedEdgeId(null);
      setDraft(null);
    },
    [setFlowNodes],
  );

  useEffect(() => {
    if (!fetchedWorkflow || fetchedWorkflow.project_id !== projectId) return;
    setWorkflow((current) => {
      if (current?.id === fetchedWorkflow.id) return current;
      showWorkflow(fetchedWorkflow);
      return fetchedWorkflow;
    });
  }, [fetchedWorkflow, projectId, showWorkflow]);

  const graph: WorkflowGraph = useMemo(
    () => draft ?? { nodes: workflow?.nodes ?? [], edges: workflow?.edges ?? [] },
    [draft, workflow],
  );
  const flowEdges = useMemo(
    () => buildFlowEdges(graph.edges, selectedEdgeId),
    [graph.edges, selectedEdgeId],
  );
  const selectedNode = useMemo(
    () =>
      graph.nodes.find((node) => node.node_id === selectedNodeId) ??
      (selectedEdgeId ? null : (graph.nodes[0] ?? null)),
    [graph.nodes, selectedEdgeId, selectedNodeId],
  );
  const selectedEdge = graph.edges.find((edge) => edge.edge_id === selectedEdgeId) ?? null;

  // --- runs -----------------------------------------------------------------------------------
  const explicitRunId = onSelectedRunChange ? controlledRunId : localRunId;
  const [newestRunId, setNewestRunId] = useState<string | undefined>(undefined);
  const selectedRunId = explicitRunId ?? newestRunId ?? null;
  const runHistory = useWorkflowRunHistory(projectId, workflow?.id ?? null, selectedRunId);
  const latestRunId = useMemo(
    () =>
      [...(runHistory.runsQuery.data ?? [])].sort((a, b) =>
        compareNewestFirst(a.created_at, b.created_at),
      )[0]?.run_id,
    [runHistory.runsQuery.data],
  );
  useEffect(() => setNewestRunId(latestRunId), [latestRunId]);
  const selectedRun =
    runHistory.runQuery.data && runHistory.runQuery.data.run_id === selectedRunId
      ? runHistory.runQuery.data
      : undefined;

  const { reset: resetApproval } = approveGate;
  const selectRun = useCallback(
    (runId: string | undefined) => {
      setCancelNotice(null);
      setPendingApprovalNodeId(null);
      resetApproval();
      if (onSelectedRunChange) onSelectedRunChange(runId);
      else setLocalRunId(runId);
    },
    [onSelectedRunChange, resetApproval],
  );

  const executionById = useMemo(
    () => new Map((selectedRun?.node_executions ?? []).map((item) => [item.node_id, item])),
    [selectedRun],
  );
  const nodeExecutionSummary = useMemo(() => {
    const map = new Map<string, NodeExecutionSummary>();
    for (const item of selectedRun?.node_executions ?? []) {
      map.set(item.node_id, { state: item.state, cacheHit: item.cache_hit });
    }
    return map;
  }, [selectedRun]);

  // Saved nodes keep their execution order; nodes added in the draft follow, in insertion order.
  const orderIndexById = useMemo(() => {
    const order = new Map((workflow?.execution_order ?? []).map((id, index) => [id, index]));
    for (const node of graph.nodes) {
      if (!order.has(node.node_id)) order.set(node.node_id, order.size);
    }
    return order;
  }, [graph.nodes, workflow?.execution_order]);

  const displayNodes = useMemo(() => {
    const byId = new Map(graph.nodes.map((node) => [node.node_id, node]));
    return flowNodes
      .filter((flowNode) => byId.has(flowNode.id))
      .map((flowNode) => {
        const node = byId.get(flowNode.id)!;
        const entry = catalog.get(node.node_type);
        return {
          ...flowNode,
          data: {
            ...flowNode.data,
            node,
            orderIndex: orderIndexById.get(node.node_id) ?? 0,
            cacheKey: draft ? "" : (workflow?.cache_keys[node.node_id] ?? ""),
            execution: nodeExecutionSummary.get(node.node_id) ?? null,
            isSelected: node.node_id === selectedNode?.node_id,
            ports: nodePorts(node, catalog, graph.edges),
            executor: entry?.executor,
            spendsQuota: entry?.spends_quota ?? false,
          },
        };
      });
  }, [
    catalog,
    draft,
    flowNodes,
    graph.edges,
    graph.nodes,
    nodeExecutionSummary,
    orderIndexById,
    selectedNode,
    workflow?.cache_keys,
  ]);

  const listedNodeIds = useMemo(
    () =>
      graph.nodes
        .map((node) => node.node_id)
        .sort((a, b) => (orderIndexById.get(a) ?? 0) - (orderIndexById.get(b) ?? 0)),
    [graph.nodes, orderIndexById],
  );

  const runBusy = preflightRun.isPending || executeWorkflow.isPending || pendingRun !== null;
  const needsStartNode = runMode === "from_here" || runMode === "downstream";
  const effectiveStartNodeId = selectedNode?.node_id ?? null;
  const canExecute =
    Boolean(workflow) && !runBusy && !dirty && (!needsStartNode || Boolean(effectiveStartNodeId));

  // --- create / layout ------------------------------------------------------------------------
  function submitCreate() {
    setLayoutSavedVersion(null);
    setGraphSavedVersion(null);
    createWorkflow.mutate(
      {
        name: workflowName.trim() || t("create.defaultName"),
        description: workflowDesc.trim() || t("create.defaultDescription"),
        use_default_m3_template: true,
        template,
      },
      {
        onSuccess: (created) => {
          setConfirmingReplace(false);
          setPendingApprovalNodeId(null);
          setPendingRun(null);
          executeWorkflow.reset();
          preflightRun.reset();
          approveGate.reset();
          saveLayout.reset();
          updateGraph.reset();
          setEditProblem(null);
          setWorkflow(created);
          showWorkflow(created);
          selectRun(undefined);
        },
      },
    );
  }

  function sendLayout(next: QueuedLayout) {
    if (layoutInFlight.current) {
      queuedLayout.current = next;
      return;
    }
    layoutInFlight.current = true;
    setLayoutSavedVersion(null);
    const settle = () => {
      layoutInFlight.current = false;
      const queued = queuedLayout.current;
      queuedLayout.current = null;
      if (queued) sendLayout(queued);
    };
    saveLayout.mutate(next.workflowId, next.layout, {
      onSuccess: (saved) => {
        setLayoutSavedVersion(saved.version_number);
        settle();
      },
      onError: settle,
    });
  }

  // While the layout is automatic, re-grid it to whatever column count fits the canvas best.
  function handleCanvasSize(size: CanvasSize) {
    canvasSize.current = size;
    if (!workflow || !autoLayout || autoLayout.workflowId !== workflow.id || dirty) return;
    const plan = planAutoLayout(workflow.nodes.length, size.width, size.height);
    if (plan.columns !== autoLayout.columns) {
      setFlowNodes((current) => regridFlowNodes(current, plan.columns));
    }
    if (plan.columns !== autoLayout.columns || plan.mode !== autoLayout.mode) {
      setAutoLayout({ ...autoLayout, ...plan });
      setViewportMode(plan.mode);
      setViewportRevision((revision) => revision + 1);
    }
  }

  const handleNodeDragStop: OnNodeDrag<WorkflowFlowNode> = (_event, _node, draggedNodes) => {
    if (!workflow) return;
    setAutoLayout(null);
    // With unsaved graph edits the positions are saved together with the graph instead.
    if (dirty) return;
    const dropped = new Map(draggedNodes.map((node) => [node.id, node.position]));
    const layout = layoutFromNodes(
      flowNodes.map((node) => ({ id: node.id, position: dropped.get(node.id) ?? node.position })),
    );
    sendLayout({ workflowId: workflow.id, layout });
  };

  // --- graph editing --------------------------------------------------------------------------
  function editGraph(next: WorkflowGraph) {
    setDraft(next);
    setGraphSavedVersion(null);
    setLayoutSavedVersion(null);
    setEditProblem(null);
    updateGraph.reset();
  }

  function handleAddNode(entry: WorkflowNodeType) {
    const { graph: next, nodeId } = addNode(graph, entry);
    const node = next.nodes[next.nodes.length - 1]!;
    setFlowNodes((current) => {
      const maxY = current.reduce((max, item) => Math.max(max, item.position.y), -200);
      return [
        ...current,
        {
          id: nodeId,
          type: "workflowNode",
          position: current.length === 0 ? gridPosition(0) : { x: 0, y: maxY + 200 },
          data: {
            node,
            orderIndex: next.nodes.length - 1,
            cacheKey: "",
            execution: null,
            isSelected: false,
            ports: { inputs: [], outputs: [] },
            executor: entry.executor,
            spendsQuota: entry.spends_quota,
          },
        },
      ];
    });
    setAutoLayout(null);
    editGraph(next);
    setSelectedEdgeId(null);
    setSelectedNodeId(nodeId);
  }

  function handleConnect(connection: PortConnection) {
    const result = connectPorts(graph, catalog, connection);
    if (result.problem) {
      setEditProblem(result.problem);
      return;
    }
    editGraph(result.graph);
  }

  function handleFlowConnect(connection: Connection) {
    if (!connection.sourceHandle || !connection.targetHandle) return;
    handleConnect({
      source: connection.source,
      sourcePort: connection.sourceHandle,
      target: connection.target,
      targetPort: connection.targetHandle,
    });
  }

  function isValidFlowConnection(connection: Connection | Edge) {
    if (!connection.sourceHandle || !connection.targetHandle) return false;
    return (
      connectionProblem(graph, catalog, {
        source: connection.source,
        sourcePort: connection.sourceHandle,
        target: connection.target,
        targetPort: connection.targetHandle,
      }) === null
    );
  }

  function confirmDelete() {
    if (!pendingDelete) return;
    if (pendingDelete.kind === "node") {
      const nodeId = pendingDelete.nodeId;
      editGraph(removeNode(graph, nodeId));
      setFlowNodes((current) => current.filter((node) => node.id !== nodeId));
      setSelectedNodeId(null);
    } else {
      editGraph(removeEdge(graph, pendingDelete.edgeId));
      setSelectedEdgeId(null);
    }
    setPendingDelete(null);
  }

  function saveGraph() {
    if (!workflow || !draft) return;
    const ids = new Set(draft.nodes.map((node) => node.node_id));
    const request = {
      ...serializeGraph(draft),
      ui_layout: layoutFromNodes(flowNodes.filter((node) => ids.has(node.id))),
    };
    updateGraph.mutate(workflow.id, request, {
      onSuccess: (saved) => {
        setWorkflow((current) => (current ? savedWorkflow(current, request, saved) : current));
        setDraft(null);
        setGraphSavedVersion(saved.current_version);
      },
    });
  }

  function discardDraft() {
    if (!workflow) return;
    const savedIds = new Set(workflow.nodes.map((node) => node.node_id));
    const rebuilt = buildFlowNodes(workflow, autoLayout?.columns ?? 3);
    setFlowNodes((current) => {
      const kept = current.filter((node) => savedIds.has(node.id));
      const keptIds = new Set(kept.map((node) => node.id));
      return [...kept, ...rebuilt.filter((node) => !keptIds.has(node.id))];
    });
    setDraft(null);
    setEditProblem(null);
    updateGraph.reset();
    setSelectedEdgeId(null);
    setConfirmingDiscard(false);
  }

  // --- running --------------------------------------------------------------------------------
  function startRun(request: WorkflowPreflightRequest, trigger: HTMLElement | null) {
    if (!workflow || runBusy || dirty || runRequestInFlight.current) return;
    runRequestInFlight.current = true;
    const settle = () => {
      runRequestInFlight.current = false;
    };
    runTrigger.current = trigger;
    executeWorkflow.reset();
    preflightRun.reset();
    if (request.run_mode === "dry_run") {
      // Planning only: never executes a node and never spends quota, so no confirmation.
      executeWorkflow.mutate(workflow.id, request, {
        onSuccess: (result) => {
          settle();
          selectRun(result.run_id);
          runHistory.restartPolling();
        },
        onError: settle,
      });
      return;
    }
    preflightRun.mutate(workflow.id, request, {
      onSuccess: (preflight) => {
        settle();
        setPendingRun({ request, preflight, stale: false });
      },
      onError: settle,
    });
  }

  function confirmRun() {
    if (!workflow || !pendingRun || runRequestInFlight.current) return;
    runRequestInFlight.current = true;
    const settle = () => {
      runRequestInFlight.current = false;
    };
    const { request, preflight } = pendingRun;
    preflightRun.reset();
    executeWorkflow.mutate(
      workflow.id,
      { ...request, quota_confirmation: preflight.quota_confirmation },
      {
        onSuccess: (result) => {
          settle();
          setPendingRun(null);
          selectRun(result.run_id);
          runHistory.restartPolling();
        },
        onError: (error) => {
          if (!needsFreshConfirmation(error)) {
            settle();
            return;
          }
          // The plan or its spending changed: show the new summary and ask again.
          executeWorkflow.reset();
          preflightRun.mutate(workflow.id, request, {
            onSuccess: (fresh) => {
              settle();
              setPendingRun({ request, preflight: fresh, stale: true });
            },
            onError: settle,
          });
        },
      },
    );
  }

  function closeRunDialog() {
    setPendingRun(null);
    executeWorkflow.reset();
    preflightRun.reset();
  }

  function requestApproval(nodeId: string) {
    approveGate.reset();
    setSelectedNodeId(nodeId);
    setSelectedEdgeId(null);
    setPendingApprovalNodeId(nodeId);
  }

  function confirmApproval() {
    if (!workflow || !selectedRun || !pendingApprovalNodeId) return;
    approveGate.mutate(workflow.id, selectedRun.run_id, pendingApprovalNodeId, {
      onSuccess: () => {
        setPendingApprovalNodeId(null);
        runHistory.restartPolling();
      },
      onError: () => setPendingApprovalNodeId(null),
    });
  }

  function confirmCancel() {
    if (!workflow || !selectedRun) return;
    cancelRun.mutate(workflow.id, selectedRun.run_id, cancelTasks, {
      onSuccess: (result) => {
        setConfirmingCancel(false);
        setCancelNotice({ kind: "canceled", result });
      },
      onError: (error) => {
        if (!isAlreadyFinished(error)) return;
        // Not a failure: the run ended before the cancel arrived.
        setConfirmingCancel(false);
        cancelRun.reset();
        setCancelNotice({ kind: "alreadyFinished" });
      },
    });
  }

  const runError = executeWorkflow.isError
    ? actionErrorMessage(executeWorkflow.error, activeAdminToken, t("quota.runAction"))
    : preflightRun.isError
      ? actionErrorMessage(preflightRun.error, activeAdminToken, t("controls.preflightAction"))
      : null;

  const canceledCount =
    cancelNotice?.kind === "canceled" ? (cancelNotice.result.canceled_work_ids ?? []).length : 0;
  const cancelNoticeText =
    cancelNotice?.kind === "alreadyFinished"
      ? t("run.alreadyFinished")
      : cancelNotice?.kind === "canceled"
        ? canceledCount > 0
          ? t("run.canceledWork", { count: canceledCount })
          : t("run.canceledRunOnly")
        : null;

  const deleteEdgeTarget =
    pendingDelete?.kind === "edge"
      ? graph.edges.find((edge) => edge.edge_id === pendingDelete.edgeId)
      : null;

  return (
    <div data-testid="workflow-canvas-page" data-project-id={projectId} className="space-y-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          workflow ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={createWorkflow.isPending || confirmingReplace}
                onClick={() => {
                  // A failure from an earlier attempt must not greet the new confirmation.
                  createWorkflow.reset();
                  setConfirmingReplace(true);
                }}
              >
                <Plus className="size-4" aria-hidden="true" />
                {t("create.createNew")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saveLayout.isPending || dirty}
                onClick={() =>
                  sendLayout({ workflowId: workflow.id, layout: layoutFromNodes(flowNodes) })
                }
              >
                {saveLayout.isPending ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="size-4" aria-hidden="true" />
                )}
                {t("layout.save")}
              </Button>
            </div>
          ) : undefined
        }
      />

      <div
        role="note"
        className="flex items-start gap-2 rounded-xl border border-info/25 bg-info/5 p-3 text-sm text-muted-foreground"
      >
        <Info className="mt-0.5 size-4 shrink-0 text-info" aria-hidden="true" />
        <p>{t("persistNote")}</p>
      </div>

      {workflowQuery.isError && !isNoWorkflowYet && !workflow && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          <span>{authErrorMessage(workflowQuery.error, activeAdminToken, t("loadResource"))}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void workflowQuery.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      )}

      {confirmingReplace && workflow && (
        <ConfirmActionDialog
          title={t("create.replaceTitle")}
          confirmLabel={t("create.replaceAction")}
          isSubmitting={createWorkflow.isPending}
          error={
            createWorkflow.isError
              ? actionErrorMessage(createWorkflow.error, activeAdminToken, t("create.action"))
              : null
          }
          onConfirm={submitCreate}
          onCancel={() => setConfirmingReplace(false)}
        >
          <p>
            <Trans
              t={t}
              i18nKey="create.replaceBody"
              values={{ name: workflow.name, id: workflow.id }}
              components={{ mono: <span className="font-mono" /> }}
            />
          </p>
          {dirty && <p className="font-medium text-warning">{t("create.unsavedWarning")}</p>}
          <TemplatePicker
            value={template}
            onChange={setTemplate}
            name="workflow-template-replace"
          />
        </ConfirmActionDialog>
      )}

      {/* While the replace confirmation is open the modal shows the error itself. */}
      {createWorkflow.isError && !(confirmingReplace && workflow) && (
        <p role="alert" className="text-xs text-destructive">
          {actionErrorMessage(createWorkflow.error, activeAdminToken, t("create.action"))}
        </p>
      )}

      {saveLayout.isError && (
        <p role="alert" className="text-xs text-destructive">
          {actionErrorMessage(saveLayout.error, activeAdminToken, t("layout.saveAction"))}
        </p>
      )}

      {layoutSavedVersion !== null && (
        <p
          role="status"
          className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success"
        >
          {t("layout.saved", { version: layoutSavedVersion })}
        </p>
      )}

      {!workflow ? (
        <div className="rounded-2xl border border-dashed border-border p-8">
          <div className="mx-auto max-w-xl space-y-4 text-center">
            <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <GitBranch className="size-6" aria-hidden="true" />
            </div>
            <h3 className="text-base font-semibold">{t("create.emptyTitle")}</h3>
            <p className="text-sm text-muted-foreground">{t("create.emptyDescription")}</p>

            <TemplatePicker value={template} onChange={setTemplate} name="workflow-template" />

            <div className="grid gap-3 text-left sm:grid-cols-2">
              <label className="space-y-1 text-xs font-medium">
                <span>{t("create.nameLabel")}</span>
                <input
                  value={workflowName}
                  onChange={(event) => setWorkflowName(event.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>
              <label className="space-y-1 text-xs font-medium">
                <span>{t("create.descriptionLabel")}</span>
                <input
                  value={workflowDesc}
                  onChange={(event) => setWorkflowDesc(event.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>
            </div>
            <Button type="button" disabled={createWorkflow.isPending} onClick={submitCreate}>
              {createWorkflow.isPending ? (
                <>
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                  {t("create.initializing")}
                </>
              ) : (
                <>
                  <Plus className="size-4" aria-hidden="true" />
                  {t("create.createPipeline")}
                </>
              )}
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-[var(--glass-strong)] px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">{workflow.name}</span>
                <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-xs font-medium text-primary">
                  v{workflow.current_version}
                </span>
                <span className="font-mono text-xs text-muted-foreground">
                  {t("summary.nodes", { count: graph.nodes.length })} ·{" "}
                  {t("summary.edges", { count: graph.edges.length })}
                </span>
              </div>
              <span className="font-mono text-xs text-muted-foreground">
                {t("summary.id", { id: workflow.id })}
              </span>
            </div>

            {(dirty || updateGraph.isError || graphSavedVersion !== null || editProblem) && (
              <div
                data-testid="workflow-save-bar"
                className={cn(
                  "space-y-2 rounded-2xl border px-4 py-3 text-xs",
                  dirty ? "border-warning/40 bg-warning/10" : "border-border bg-secondary",
                )}
              >
                {dirty && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{t("graph.unsaved")}</span>
                    <span className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={updateGraph.isPending}
                        onClick={saveGraph}
                      >
                        {updateGraph.isPending ? (
                          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Save className="size-3.5" aria-hidden="true" />
                        )}
                        {updateGraph.isPending ? t("graph.saving") : t("graph.save")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={updateGraph.isPending}
                        onClick={() => setConfirmingDiscard(true)}
                      >
                        <Undo2 className="size-3.5" aria-hidden="true" />
                        {t("graph.discard")}
                      </Button>
                    </span>
                  </div>
                )}
                {editProblem && (
                  <p role="alert" className="text-destructive">
                    {t(`connections.problems.${editProblem}`)}
                  </p>
                )}
                {updateGraph.isError && (
                  <p role="alert" className="text-destructive">
                    {actionErrorMessage(updateGraph.error, activeAdminToken, t("graph.saveAction"))}
                  </p>
                )}
                {graphSavedVersion !== null && !dirty && (
                  <p role="status" className="text-success">
                    {t("graph.saved", { version: graphSavedVersion })}
                  </p>
                )}
              </div>
            )}

            <WorkflowFlowCanvas
              nodes={displayNodes}
              edges={flowEdges}
              onNodesChange={onFlowNodesChange}
              onNodeSelect={(nodeId) => {
                setSelectedNodeId(nodeId);
                setSelectedEdgeId(null);
              }}
              onNodeDragStop={handleNodeDragStop}
              onConnect={handleFlowConnect}
              isValidConnection={isValidFlowConnection}
              onEdgeSelect={(edgeId) => setSelectedEdgeId(edgeId)}
              onSizeChange={handleCanvasSize}
              viewportKey={`${workflow.id}:${viewportRevision}`}
              viewportMode={viewportMode}
            />
            <p className="text-xs text-muted-foreground">{t("layout.dragHint")}</p>

            <section aria-label={t("nodeList.ariaLabel")} className="glass rounded-3xl p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t("nodeList.title")}
              </h3>
              <ul className="mt-2.5 grid gap-1.5 sm:grid-cols-2">
                {listedNodeIds.map((nodeId, orderIndex) => {
                  const node = graph.nodes.find((item) => item.node_id === nodeId);
                  if (!node) return null;
                  const state = nodeExecutionSummary.get(nodeId)?.state;
                  const executor = catalog.get(node.node_type)?.executor;
                  const isSelected = selectedNode?.node_id === nodeId;
                  return (
                    <li key={nodeId}>
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => {
                          setSelectedNodeId(nodeId);
                          setSelectedEdgeId(null);
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isSelected
                            ? "border-primary bg-primary/5"
                            : "border-border hover:border-primary/40",
                        )}
                      >
                        <span className="min-w-0 truncate">
                          <span className="font-mono text-muted-foreground">{orderIndex + 1}.</span>{" "}
                          <span className="font-mono font-semibold">{nodeId}</span>{" "}
                          <span className="text-muted-foreground">{node.node_type}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          <span
                            className={cn(
                              "rounded border px-1.5 py-px text-xs",
                              executorBadgeClass(executor),
                            )}
                          >
                            {executorLabel(executor)}
                          </span>
                          <span
                            className={cn(
                              "rounded-full border px-2 py-0.5 text-xs font-semibold",
                              nodeStateBadgeClass(state),
                            )}
                          >
                            {nodeStateLabel(state)}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>

            <NodePalette
              catalog={nodeTypesQuery.data}
              isPending={nodeTypesQuery.isPending}
              error={
                nodeTypesQuery.isError
                  ? authErrorMessage(
                      nodeTypesQuery.error,
                      activeAdminToken,
                      t("palette.loadResource"),
                    )
                  : null
              }
              disabled={updateGraph.isPending}
              onAdd={handleAddNode}
              onRetry={() => void nodeTypesQuery.refetch()}
            />
          </div>

          <div className="space-y-4 lg:col-span-4">
            <section
              aria-label={t("controls.ariaLabel")}
              className="space-y-3.5 rounded-2xl border border-border bg-[var(--glass-strong)] p-4"
            >
              <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                <Sparkles className="size-4 text-primary" aria-hidden="true" />
                {t("controls.title")}
              </h3>

              <label className="block space-y-1 text-xs font-medium">
                <span>{t("controls.runMode")}</span>
                <select
                  aria-label={t("controls.runMode")}
                  aria-describedby="workflow-run-mode-hint"
                  value={runMode}
                  onChange={(event) =>
                    setRunMode(event.target.value as WorkflowRunRequest["run_mode"])
                  }
                  className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {RUN_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {t(`controls.runModes.${mode}`)}
                    </option>
                  ))}
                </select>
                <span
                  id="workflow-run-mode-hint"
                  className="block font-normal leading-relaxed text-muted-foreground"
                >
                  <code className="font-mono">{runMode}</code> —{" "}
                  {t(`controls.runModeHints.${runMode}`)}
                </span>
              </label>

              {needsStartNode && (
                <div className="rounded-lg border border-border bg-card px-3 py-2 text-xs">
                  <span className="text-muted-foreground">{t("controls.startNode")}</span>
                  <strong className="font-mono text-foreground">
                    {effectiveStartNodeId ?? t("controls.noneSelected")}
                  </strong>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={forceRerun}
                  onChange={(event) => setForceRerun(event.target.checked)}
                  className="rounded border-input"
                />
                <span>{t("controls.forceRerun")}</span>
              </label>

              {dirty && <p className="text-xs text-warning">{t("graph.runBlockedDirty")}</p>}

              {!pendingRun && runError && (
                <p role="alert" className="text-xs text-destructive">
                  {runError}
                </p>
              )}

              <Button
                type="button"
                className="w-full"
                disabled={!canExecute}
                onClick={(event) =>
                  startRun(
                    {
                      run_mode: runMode,
                      force_rerun: forceRerun,
                      start_node_id: needsStartNode ? effectiveStartNodeId : null,
                    },
                    event.currentTarget,
                  )
                }
              >
                {preflightRun.isPending ? (
                  <>
                    <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                    {t("controls.checking")}
                  </>
                ) : executeWorkflow.isPending ? (
                  <>
                    <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                    {t("controls.running")}
                  </>
                ) : (
                  <>
                    <Play className="size-4" aria-hidden="true" />
                    {runMode === "dry_run"
                      ? t("controls.runDryRun")
                      : t("controls.execute", { mode: runMode })}
                  </>
                )}
              </Button>
            </section>

            {selectedEdge && (
              <section
                aria-label={t("connections.selectedEdge")}
                className="space-y-2 glass rounded-3xl p-4 text-xs"
              >
                <h3 className="text-sm font-semibold">{t("connections.selectedEdge")}</h3>
                <p className="font-mono">
                  {selectedEdge.source_node_id}.{selectedEdge.source_port} →{" "}
                  {selectedEdge.target_node_id}.{selectedEdge.target_port}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={updateGraph.isPending}
                  onClick={() => setPendingDelete({ kind: "edge", edgeId: selectedEdge.edge_id })}
                >
                  {t("connections.remove", { edge: selectedEdge.edge_id })}
                </Button>
              </section>
            )}

            {selectedNode && (
              <NodeInspector
                node={selectedNode}
                graph={graph}
                catalog={catalog}
                cacheKey={dirty ? undefined : workflow.cache_keys[selectedNode.node_id]}
                execution={executionById.get(selectedNode.node_id) ?? null}
                editingDisabled={updateGraph.isPending}
                runFromHereDisabled={runBusy || dirty}
                approvalDisabled={approveGate.isPending || pendingApprovalNodeId !== null}
                onRunFromHere={(trigger) =>
                  startRun(
                    {
                      run_mode: "from_here",
                      force_rerun: forceRerun,
                      start_node_id: selectedNode.node_id,
                    },
                    trigger,
                  )
                }
                onReviewGate={() => requestApproval(selectedNode.node_id)}
                onDeleteNode={() =>
                  setPendingDelete({ kind: "node", nodeId: selectedNode.node_id })
                }
                onDeleteEdge={(edgeId) => setPendingDelete({ kind: "edge", edgeId })}
                onConnect={handleConnect}
                onApplyConfig={(config) =>
                  editGraph(updateNodeConfig(graph, selectedNode.node_id, config))
                }
                onNavigate={onNavigate}
              />
            )}

            {approveGate.isError && (
              <p role="alert" className="text-xs text-destructive">
                {actionErrorMessage(
                  approveGate.error,
                  activeAdminToken,
                  t("inspector.approveAction"),
                )}
              </p>
            )}

            {selectedRunId && (
              <RunDetailPanel
                run={selectedRun}
                isPending={runHistory.runQuery.isPending}
                error={
                  runHistory.runQuery.isError
                    ? authErrorMessage(
                        runHistory.runQuery.error,
                        activeAdminToken,
                        t("run.loadResource"),
                      )
                    : null
                }
                onRetry={runHistory.refresh}
                currentVersion={workflow.current_version}
                approvalDisabled={approveGate.isPending || pendingApprovalNodeId !== null}
                onReviewGate={requestApproval}
                cancelDisabled={cancelRun.isPending || confirmingCancel}
                onCancel={() => {
                  cancelRun.reset();
                  setCancelTasks(false);
                  setCancelNotice(null);
                  setConfirmingCancel(true);
                }}
                notice={cancelNoticeText}
              />
            )}

            <RunHistoryPanel
              runs={runHistory.runsQuery.data}
              isPending={runHistory.runsQuery.isPending}
              error={
                runHistory.runsQuery.isError
                  ? authErrorMessage(
                      runHistory.runsQuery.error,
                      activeAdminToken,
                      t("history.loadResource"),
                    )
                  : null
              }
              pollingStopped={runHistory.pollingStopped}
              selectedRunId={selectedRunId}
              onSelect={selectRun}
              onRefresh={runHistory.refresh}
            />
          </div>
        </div>
      )}

      {pendingRun && (
        <QuotaConfirmDialog
          preflight={pendingRun.preflight}
          forceRerun={Boolean(pendingRun.request.force_rerun)}
          stale={pendingRun.stale}
          isSubmitting={executeWorkflow.isPending || preflightRun.isPending}
          error={runError}
          returnFocusTo={() => runTrigger.current}
          onConfirm={confirmRun}
          onCancel={closeRunDialog}
        />
      )}

      {pendingApprovalNodeId && selectedRun && (
        <ConfirmActionDialog
          title={t("inspector.approveTitle", { id: pendingApprovalNodeId })}
          confirmLabel={
            approveGate.isPending ? t("inspector.approving") : t("inspector.approveAndResume")
          }
          isSubmitting={approveGate.isPending}
          onConfirm={confirmApproval}
          onCancel={() => setPendingApprovalNodeId(null)}
        >
          <p>{t("inspector.approveBody")}</p>
        </ConfirmActionDialog>
      )}

      {confirmingCancel && selectedRun && (
        <ConfirmActionDialog
          title={t("run.cancelTitle", { id: selectedRun.run_id })}
          confirmLabel={t("run.cancelConfirm")}
          destructive
          isSubmitting={cancelRun.isPending}
          error={
            cancelRun.isError
              ? actionErrorMessage(cancelRun.error, activeAdminToken, t("run.cancelAction"))
              : null
          }
          onConfirm={confirmCancel}
          onCancel={() => setConfirmingCancel(false)}
        >
          <p>{t("run.cancelBody")}</p>
          <label className="flex items-start gap-2 pt-1 text-foreground">
            <input
              type="checkbox"
              checked={cancelTasks}
              onChange={(event) => setCancelTasks(event.target.checked)}
              className="mt-0.5"
            />
            <span>{t("run.cancelTasks")}</span>
          </label>
        </ConfirmActionDialog>
      )}

      {pendingDelete && (
        <ConfirmActionDialog
          title={
            pendingDelete.kind === "node"
              ? t("inspector.deleteTitle", { id: pendingDelete.nodeId })
              : t("connections.removeTitle", { edge: pendingDelete.edgeId })
          }
          confirmLabel={
            pendingDelete.kind === "node"
              ? t("inspector.deleteConfirm")
              : t("connections.removeConfirm")
          }
          destructive
          onConfirm={confirmDelete}
          onCancel={() => setPendingDelete(null)}
        >
          <p>
            {pendingDelete.kind === "node"
              ? t("inspector.deleteBody", {
                  count: edgesOfNode(graph, pendingDelete.nodeId).length,
                })
              : deleteEdgeTarget
                ? t("connections.removeBody", {
                    source: deleteEdgeTarget.source_node_id,
                    sourcePort: deleteEdgeTarget.source_port,
                    target: deleteEdgeTarget.target_node_id,
                    targetPort: deleteEdgeTarget.target_port,
                  })
                : null}
          </p>
        </ConfirmActionDialog>
      )}

      {confirmingDiscard && (
        <ConfirmActionDialog
          title={t("graph.discardTitle")}
          confirmLabel={t("graph.discardConfirm")}
          destructive
          onConfirm={discardDraft}
          onCancel={() => setConfirmingDiscard(false)}
        >
          <p>{t("graph.discardBody")}</p>
        </ConfirmActionDialog>
      )}
    </div>
  );
}

export default WorkflowCanvasPage;
