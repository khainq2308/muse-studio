import { Clapperboard, ListChecks, PackageCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { WorkflowNodeExecution } from "@/features/workflow-canvas/api";
import type { WorkflowNavigationTarget } from "@/features/workflow-canvas/search";
import { nodeOutputRefs } from "@/features/workflow-canvas/workflow-model";

/** Shot links shown per node; the rest is summarized as a count. */
const MAX_SHOT_LINKS = 5;

interface NodeOutputLinksProps {
  execution: WorkflowNodeExecution;
  onNavigate?: (target: WorkflowNavigationTarget) => void;
}

/**
 * Links from a node's recorded output to where its work can be followed: the generation tasks of
 * `VideoGenerate` / `WaitForTask` in the Queue Monitor, frame-chained shots on the Shot stage and
 * the export of `VideoExport` in Deliver.
 */
export function NodeOutputLinks({ execution, onNavigate }: NodeOutputLinksProps) {
  const { t } = useTranslation("workflow-canvas");
  const refs = nodeOutputRefs(execution);
  const hasTasks = refs.taskIds.length > 0;
  const isExport = execution.node_type === "VideoExport" && (refs.exportId || refs.assetId);
  if (!hasTasks && refs.blockedShotIds.length === 0 && !isExport) return null;

  return (
    <div className="space-y-1.5 text-xs" data-testid={`node-output-links-${execution.node_id}`}>
      <p className="font-medium text-muted-foreground">{t("inspector.outputs")}</p>
      {hasTasks && (
        <p>
          {t("inspector.taskCount", { count: refs.taskIds.length })}
          {refs.pendingTaskIds.length > 0 &&
            ` · ${t("inspector.pendingTasks", { count: refs.pendingTaskIds.length })}`}
          {refs.failedTaskIds.length > 0 &&
            ` · ${t("inspector.failedTasks", { count: refs.failedTaskIds.length })}`}
        </p>
      )}
      {isExport && (
        <p className="font-mono">
          {refs.exportId && t("inspector.exportRef", { id: refs.exportId })}
          {refs.assetId && ` · ${t("inspector.assetRef", { id: refs.assetId })}`}
        </p>
      )}
      {refs.blockedShotIds.length > 0 && <p>{t("inspector.blockedShots")}</p>}
      {onNavigate && (
        <div className="flex flex-wrap gap-1.5">
          {hasTasks && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onNavigate({ module: "queue-monitor" })}
            >
              <ListChecks className="size-3.5" aria-hidden="true" />
              {t("inspector.openQueue")}
            </Button>
          )}
          {refs.blockedShotIds.slice(0, MAX_SHOT_LINKS).map((shotId) => (
            <Button
              key={shotId}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onNavigate({ module: "shot-board", shotId })}
            >
              <Clapperboard className="size-3.5" aria-hidden="true" />
              {t("inspector.openShot", { id: shotId })}
            </Button>
          ))}
          {isExport && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onNavigate({ module: "deliver" })}
            >
              <PackageCheck className="size-3.5" aria-hidden="true" />
              {t("inspector.openDeliver")}
            </Button>
          )}
        </div>
      )}
      {refs.blockedShotIds.length > MAX_SHOT_LINKS && (
        <p className="text-muted-foreground">
          {t("inspector.moreShots", { count: refs.blockedShotIds.length - MAX_SHOT_LINKS })}
        </p>
      )}
    </div>
  );
}
