import { Coins, Link2, Play, ShieldCheck, Trash2, Unlink } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { WorkflowNodeExecution } from "@/features/workflow-canvas/api";
import { NodeConfigForm } from "@/features/workflow-canvas/components/node-config-form";
import { NodeOutputLinks } from "@/features/workflow-canvas/components/node-output-links";
import {
  executorBadgeClass,
  executorLabel,
  nodeStateBadgeClass,
  nodeStateLabel,
} from "@/features/workflow-canvas/components/node-state";
import {
  connectableTargets,
  edgesOfNode,
  nodePorts,
  type NodeTypeCatalog,
  type PortConnection,
  type WorkflowGraph,
  type WorkflowNodeOut,
} from "@/features/workflow-canvas/graph-edit";
import type { WorkflowNavigationTarget } from "@/features/workflow-canvas/search";
import type { components } from "@/lib/api/schema";
import { cn } from "@/lib/utils";

type JsonValue = components["schemas"]["muse_orchestrator__api__workflows__JsonValue"];

const SELECT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring";

interface NodeInspectorProps {
  node: WorkflowNodeOut;
  graph: WorkflowGraph;
  catalog: NodeTypeCatalog;
  cacheKey: string | undefined;
  execution: WorkflowNodeExecution | null;
  editingDisabled: boolean;
  runFromHereDisabled: boolean;
  approvalDisabled: boolean;
  onRunFromHere: (trigger: HTMLElement) => void;
  onReviewGate: () => void;
  onDeleteNode: () => void;
  onDeleteEdge: (edgeId: string) => void;
  onConnect: (connection: PortConnection) => void;
  onApplyConfig: (config: Record<string, JsonValue>) => void;
  onNavigate?: (target: WorkflowNavigationTarget) => void;
}

/** The selected node: executor, state and outputs of the selected run, connections, config. */
export function NodeInspector({
  node,
  graph,
  catalog,
  cacheKey,
  execution,
  editingDisabled,
  runFromHereDisabled,
  approvalDisabled,
  onRunFromHere,
  onReviewGate,
  onDeleteNode,
  onDeleteEdge,
  onConnect,
  onApplyConfig,
  onNavigate,
}: NodeInspectorProps) {
  const { t } = useTranslation("workflow-canvas");
  const entry = catalog.get(node.node_type);
  const executor = entry?.executor;
  const edges = edgesOfNode(graph, node.node_id);

  return (
    <section aria-label={t("inspector.ariaLabel")} className="space-y-3 glass rounded-3xl p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="min-w-0 truncate text-sm font-semibold">
          {t("inspector.title")}
          <span className="font-mono">{node.node_id}</span>
        </h3>
        <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-xs text-primary">
          {node.node_type}
        </span>
      </div>

      <p className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-muted-foreground">{t("inspector.executor")}</span>
        <span className={cn("rounded border px-1.5 py-px", executorBadgeClass(executor))}>
          {executorLabel(executor)}
        </span>
        {entry?.spends_quota && (
          <span className="inline-flex items-center gap-1 rounded border border-warning/40 bg-warning/10 px-1.5 py-px text-warning">
            <Coins className="size-3" aria-hidden="true" />
            {t("executor.mayUseQuota")}
          </span>
        )}
      </p>
      {executor === "simulated" && (
        <p className="text-xs text-muted-foreground">{t("executor.simulatedHint")}</p>
      )}

      <div className="space-y-2 text-xs">
        <div>
          <p className="font-medium text-muted-foreground">{t("inspector.cacheKey")}</p>
          <p className="mt-0.5 break-all rounded bg-secondary px-2 py-1 font-mono text-xs">
            {cacheKey ?? "—"}
          </p>
        </div>
        <p>
          <span className="text-muted-foreground">{t("inspector.state")}</span>
          <span
            className={cn(
              "rounded-full border px-2 py-0.5 text-xs font-semibold",
              nodeStateBadgeClass(execution?.state),
            )}
          >
            {nodeStateLabel(execution?.state)}
          </span>
        </p>
        {execution?.error_category && (
          <p className="text-destructive">
            {t("inspector.errorCategory", { category: execution.error_category })}
          </p>
        )}
        {execution && execution.logs.length > 0 && (
          <div>
            <p className="font-medium text-muted-foreground">{t("inspector.logs")}</p>
            <ul className="mt-0.5 space-y-0.5 rounded bg-secondary px-2 py-1 text-xs">
              {execution.logs.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {execution && <NodeOutputLinks execution={execution} onNavigate={onNavigate} />}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={runFromHereDisabled}
          onClick={(event) => onRunFromHere(event.currentTarget)}
        >
          <Play className="size-3.5" aria-hidden="true" />
          {t("inspector.runFromHere")}
        </Button>
        {execution?.state === "waiting_approval" && (
          <Button type="button" size="sm" disabled={approvalDisabled} onClick={onReviewGate}>
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            {t("inspector.approveGate")}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={editingDisabled}
          onClick={onDeleteNode}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          {t("inspector.deleteNode")}
        </Button>
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        <h4 className="text-xs font-semibold">{t("connections.title")}</h4>
        {edges.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("connections.none")}</p>
        ) : (
          <ul className="space-y-1">
            {edges.map((edge) => (
              <li
                key={edge.edge_id}
                className="flex items-center justify-between gap-2 font-mono text-xs"
              >
                <span className="min-w-0 truncate">
                  {edge.source_node_id}.{edge.source_port} → {edge.target_node_id}.
                  {edge.target_port}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={editingDisabled}
                  aria-label={t("connections.remove", { edge: edge.edge_id })}
                  onClick={() => onDeleteEdge(edge.edge_id)}
                >
                  <Unlink className="size-3.5" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <ConnectForm
          key={node.node_id}
          node={node}
          graph={graph}
          catalog={catalog}
          disabled={editingDisabled}
          onConnect={onConnect}
        />
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        <h4 className="text-xs font-semibold">{t("config.title")}</h4>
        {entry ? (
          <NodeConfigForm
            key={node.node_id}
            node={node}
            schema={entry.config_schema}
            disabled={editingDisabled}
            onApply={onApplyConfig}
          />
        ) : (
          <p className="text-xs text-muted-foreground">{t("config.noCatalog")}</p>
        )}
      </div>
    </section>
  );
}

/** Keyboard-accessible alternative to dragging between handles on the canvas. */
function ConnectForm({
  node,
  graph,
  catalog,
  disabled,
  onConnect,
}: {
  node: WorkflowNodeOut;
  graph: WorkflowGraph;
  catalog: NodeTypeCatalog;
  disabled: boolean;
  onConnect: (connection: PortConnection) => void;
}) {
  const { t } = useTranslation("workflow-canvas");
  const outputs = nodePorts(node, catalog, graph.edges).outputs;
  const [sourcePort, setSourcePort] = useState(outputs[0]?.name ?? "");
  const [target, setTarget] = useState("");
  const targets = useMemo(
    () => (sourcePort ? connectableTargets(graph, catalog, node.node_id, sourcePort) : []),
    [catalog, graph, node.node_id, sourcePort],
  );
  if (outputs.length === 0) return null;
  const effectiveTarget = targets.some((item) => `${item.target}:${item.targetPort}` === target)
    ? target
    : "";

  return (
    <div className="space-y-1.5 rounded-lg border border-border p-2.5 text-xs">
      <p className="font-medium">{t("connections.connectTitle")}</p>
      <label className="block space-y-1">
        <span className="text-muted-foreground">{t("connections.outputPort")}</span>
        <select
          className={SELECT_CLASS}
          value={sourcePort}
          disabled={disabled}
          onChange={(event) => setSourcePort(event.target.value)}
        >
          {outputs.map((port) => (
            <option key={port.name} value={port.name}>
              {port.name} ({port.type ?? "?"})
            </option>
          ))}
        </select>
      </label>
      <label className="block space-y-1">
        <span className="text-muted-foreground">{t("connections.target")}</span>
        <select
          className={SELECT_CLASS}
          value={effectiveTarget}
          disabled={disabled || targets.length === 0}
          onChange={(event) => setTarget(event.target.value)}
        >
          <option value="">
            {targets.length === 0 ? t("connections.noTargets") : t("connections.chooseTarget")}
          </option>
          {targets.map((item) => (
            <option
              key={`${item.target}:${item.targetPort}`}
              value={`${item.target}:${item.targetPort}`}
            >
              {item.target}.{item.targetPort}
            </option>
          ))}
        </select>
      </label>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled || !effectiveTarget}
        onClick={() => {
          const split = effectiveTarget.lastIndexOf(":");
          const targetId = effectiveTarget.slice(0, split);
          const targetPort = effectiveTarget.slice(split + 1);
          if (split <= 0 || !targetPort) return;
          onConnect({ source: node.node_id, sourcePort, target: targetId, targetPort });
          setTarget("");
        }}
      >
        <Link2 className="size-3.5" aria-hidden="true" />
        {t("connections.connect")}
      </Button>
    </div>
  );
}
