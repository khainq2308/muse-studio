import {
  Check,
  CircleAlert,
  ClipboardCopy,
  Info,
  LoaderCircle,
  ScanSearch,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { LogicIssue, LogicReview } from "@/features/script-studio/api";
import { issuesForScriptWriter, type ShotLabel } from "@/features/script-studio/logic-review";
import { cn } from "@/lib/utils";

interface LogicReviewPanelProps {
  review: LogicReview | undefined;
  /** Enabled muse2api connections the review can run on. */
  connections: readonly { id: string; name: string }[];
  /** Each shot's script code ("2.1") and title by id, to name each issue's shot. */
  shotLabels: ReadonlyMap<string, ShotLabel>;
  isStarting: boolean;
  errorMessage: string | null;
  onStart: (connectionId: string) => void;
}

const SEVERITY_ICON = { blocker: CircleAlert, warning: TriangleAlert, info: Info } as const;
const SEVERITY_TONE = {
  blocker: "text-destructive",
  warning: "text-warning",
  info: "text-muted-foreground",
} as const;

/**
 * Chat-model review of the whole script's story logic before generation: each issue names its
 * shot, what is wrong and a suggested fix the operator can paste. Advisory; nothing is changed.
 */
export function LogicReviewPanel({
  review,
  connections,
  shotLabels,
  isStarting,
  errorMessage,
  onStart,
}: LogicReviewPanelProps) {
  const { t } = useTranslation("script-studio");
  const [connectionId, setConnectionId] = useState("");
  const [copied, setCopied] = useState(false);
  const selected = connectionId || connections[0]?.id || "";
  const running = review?.state === "queued" || review?.state === "running";
  const issues: LogicIssue[] = review?.state === "done" ? (review.issues ?? []) : [];
  return (
    <section
      aria-labelledby="logic-review-heading"
      data-testid="logic-review-panel"
      className="glass space-y-3 rounded-2xl p-4"
    >
      <div className="space-y-1">
        <h2 id="logic-review-heading" className="flex items-center gap-2 text-sm font-semibold">
          <ScanSearch className="size-4" aria-hidden="true" />
          {t("logicReview.title")}
        </h2>
        <p className="text-xs text-muted-foreground">{t("logicReview.description")}</p>
      </div>
      {connections.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("logicReview.noConnection")}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {connections.length > 1 && (
            <select
              aria-label={t("logicReview.connection")}
              value={selected}
              onChange={(event) => setConnectionId(event.target.value)}
              disabled={running || isStarting}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
            >
              {connections.map((connection) => (
                <option key={connection.id} value={connection.id}>
                  {connection.name}
                </option>
              ))}
            </select>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 rounded-full"
            disabled={!selected || running || isStarting}
            onClick={() => onStart(selected)}
          >
            {running || isStarting ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <ScanSearch aria-hidden="true" />
            )}
            {review && review.state !== "none" ? t("logicReview.rerun") : t("logicReview.run")}
          </Button>
        </div>
      )}
      <p role="status" className="text-xs" data-testid="logic-review-status">
        {review?.state === "queued" && t("logicReview.queued")}
        {review?.state === "running" && t("logicReview.running")}
        {review?.state === "failed" && t("logicReview.failed", { error: review.error ?? "" })}
        {review?.state === "done" &&
          (issues.length === 0
            ? t("logicReview.clean", { count: review.shots ?? 0 })
            : t("logicReview.found", { count: issues.length }))}
      </p>
      {review?.state === "done" && !review.current && (
        <p className="text-xs text-warning" data-testid="logic-review-stale">
          {t("logicReview.stale")}
        </p>
      )}
      {errorMessage && (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      )}
      {issues.length > 0 && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 rounded-full px-2 text-xs"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(issuesForScriptWriter(issues, shotLabels, t as never))
              .then(() => setCopied(true));
          }}
        >
          {copied ? <Check aria-hidden="true" /> : <ClipboardCopy aria-hidden="true" />}
          {copied ? t("logicReview.copied") : t("logicReview.copy")}
        </Button>
      )}
      {issues.length > 0 && (
        <ul className="max-h-[28rem] space-y-2 overflow-y-auto" data-testid="logic-review-issues">
          {issues.map((issue, index) => {
            const Icon = SEVERITY_ICON[issue.severity];
            return (
              <li
                key={`${issue.shot_id}-${index}`}
                className="space-y-1 rounded-lg border border-border/60 p-2 text-xs"
              >
                <p className="flex items-start gap-1.5">
                  <Icon
                    className={cn("mt-0.5 size-3.5 shrink-0", SEVERITY_TONE[issue.severity])}
                    aria-label={t(`logicReview.severity.${issue.severity}`)}
                  />
                  <span className="min-w-0">
                    <span className="font-medium">
                      {t("logicReview.shot", {
                        code: shotLabels.get(issue.shot_id)?.code ?? `#${issue.shot_number}`,
                        title: shotLabels.get(issue.shot_id)?.title ?? "",
                      })}
                    </span>
                    <span className="text-muted-foreground">
                      {" · "}
                      {t(`logicReview.category.${issue.category}`)}
                    </span>
                    <span className="block text-foreground">{issue.problem}</span>
                  </span>
                </p>
                {issue.fix && (
                  <p className="ml-5 rounded-md bg-muted/40 px-2 py-1 text-muted-foreground">
                    <span className="font-medium text-foreground">{t("logicReview.fix")}: </span>
                    {issue.fix}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
