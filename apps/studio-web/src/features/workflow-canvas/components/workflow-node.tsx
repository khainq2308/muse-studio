import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Coins, Cpu, ShieldCheck } from "lucide-react";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import type { WorkflowFlowNode } from "@/features/workflow-canvas/components/flow-model";
import {
  executorBadgeClass,
  executorLabel,
  nodeStateBadgeClass,
  nodeStateBorderClass,
  nodeStateLabel,
} from "@/features/workflow-canvas/components/node-state";
import { cn } from "@/lib/utils";

const HANDLE_CLASS = "size-2.5! border-2! border-card! bg-muted-foreground!";

function WorkflowNodeCard({ data }: NodeProps<WorkflowFlowNode>) {
  const { t } = useTranslation("workflow-canvas");
  const { node, orderIndex, cacheKey, execution, isSelected, ports, executor, spendsQuota } = data;
  const state = execution?.state;
  const isGate = executor === "gate" || node.node_type === "ManualApproval";
  const portRows = Math.max(ports.inputs.length, ports.outputs.length);

  return (
    <div
      data-testid={`workflow-node-${node.node_id}`}
      data-state={state ?? "not_run"}
      data-executor={executor ?? "unknown"}
      className={cn(
        "w-56 rounded-xl border-2 bg-card p-3 text-left shadow-sm transition-shadow",
        nodeStateBorderClass(state),
        isSelected && "ring-2 ring-ring/40 shadow-md",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs font-bold text-muted-foreground">
            #{orderIndex + 1}
          </span>
          <span className="truncate font-mono text-xs font-semibold text-foreground">
            {node.node_id}
          </span>
        </span>
        <span
          className={cn(
            "shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold",
            nodeStateBadgeClass(state),
          )}
        >
          {nodeStateLabel(state)}
        </span>
      </div>
      <p className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-primary">
        {isGate ? (
          <ShieldCheck className="size-3.5" aria-hidden="true" />
        ) : (
          <Cpu className="size-3.5" aria-hidden="true" />
        )}
        <span className="truncate">{node.node_type}</span>
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-1">
        <span
          data-testid={`workflow-node-executor-${node.node_id}`}
          className={cn("rounded border px-1.5 py-px text-xs", executorBadgeClass(executor))}
        >
          {executorLabel(executor)}
        </span>
        {spendsQuota && (
          <span className="inline-flex items-center gap-1 rounded border border-warning/40 bg-warning/10 px-1.5 py-px text-xs text-warning">
            <Coins className="size-3" aria-hidden="true" />
            {t("executor.mayUseQuota")}
          </span>
        )}
      </p>
      {portRows > 0 && (
        <div className="-mx-3 mt-2 space-y-0.5 border-t border-border pt-1.5">
          {Array.from({ length: portRows }, (_, index) => {
            const input = ports.inputs[index];
            const output = ports.outputs[index];
            return (
              <div
                key={index}
                className="relative flex min-h-5 items-center justify-between gap-2 px-3 font-mono text-xs text-muted-foreground"
              >
                {input ? (
                  <>
                    <Handle
                      id={input.name}
                      type="target"
                      position={Position.Left}
                      className={HANDLE_CLASS}
                      aria-label={t("canvas.inputPort", {
                        port: input.name,
                        type: input.type ?? "?",
                      })}
                    />
                    <span className="truncate" title={input.type ?? undefined}>
                      {input.name}
                    </span>
                  </>
                ) : (
                  <span />
                )}
                {output ? (
                  <>
                    <span className="truncate text-right" title={output.type ?? undefined}>
                      {output.name}
                    </span>
                    <Handle
                      id={output.name}
                      type="source"
                      position={Position.Right}
                      className={HANDLE_CLASS}
                      aria-label={t("canvas.outputPort", {
                        port: output.name,
                        type: output.type ?? "?",
                      })}
                    />
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-1.5 truncate border-t border-border pt-1.5 font-mono text-xs text-muted-foreground">
        {t("canvas.merkle", { key: cacheKey ? `${cacheKey.slice(0, 14)}…` : "—" })}
      </p>
      {execution?.cacheHit && (
        <p className="mt-0.5 text-xs font-medium text-success">{t("canvas.cacheHit")}</p>
      )}
    </div>
  );
}

export const WorkflowNode = memo(WorkflowNodeCard);
