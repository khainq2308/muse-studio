import {
  CheckCircle2,
  LoaderCircle,
  MessageSquareText,
  RotateCcw,
  TriangleAlert,
  Wand2,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConnections } from "@/entities/connection/api";
import {
  useScriptNormalization,
  useStartScriptNormalization,
  useValidateScript,
} from "@/features/script-studio/api";
import { ScriptIssueList } from "@/features/script-studio/components/script-issue-list";
import { selectTextareaLine } from "@/features/script-studio/components/select-line";
import { DEFAULT_NORMALIZER_MODEL, isNormalizationFinished } from "@/features/script-studio/state";
import { cn } from "@/lib/utils";

interface NormalizeDialogProps {
  projectId: string;
  /** The editor content when the dialog was opened; it is what gets converted. */
  sourceContent: string;
  onClose: () => void;
  /** Replaces the editor content with the reviewed v2 draft. */
  onUseDraft: (content: string) => void;
}

const fieldClass =
  "block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/**
 * Converts any script into a MuseFlow v2 draft with a muse2api chat model
 * (docs/SCRIPT_FORMAT_V2.md, layer 3): choose connection and model, follow the background job,
 * then review the original and the editable draft side by side with its validation issues.
 */
export function NormalizeDialog({
  projectId,
  sourceContent,
  onClose,
  onUseDraft,
}: NormalizeDialogProps) {
  const { t } = useTranslation("script-studio");
  const idPrefix = useId();
  const connections = useConnections();
  const chatConnections = useMemo(
    () => (connections.data ?? []).filter((c) => c.provider_type === "muse2api" && c.enabled),
    [connections.data],
  );
  const [connectionId, setConnectionId] = useState("");
  const [modelId, setModelId] = useState(DEFAULT_NORMALIZER_MODEL);
  const [jobId, setJobId] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<HTMLTextAreaElement | null>(null);

  const start = useStartScriptNormalization(projectId);
  const job = useScriptNormalization(projectId, jobId);
  const recheck = useValidateScript(projectId);
  const selectedConnection = connectionId || chatConnections[0]?.id || "";
  const current = job.data;
  const finished = isNormalizationFinished(current);

  useEffect(() => {
    if (start.data && jobId === null) setJobId(start.data.id);
  }, [jobId, start.data]);

  useEffect(() => {
    if (current?.state === "succeeded" && draft === null) setDraft(current.result_content);
  }, [current, draft]);

  const issues = recheck.data?.issues ?? current?.issues ?? [];
  const errorCount = issues.filter((issue) => issue.level === "error").length;
  const isEmpty = sourceContent.trim().length < 5;

  const begin = () => {
    setDraft(null);
    recheck.reset();
    start.mutate({
      raw_content: sourceContent,
      connection_id: selectedConnection,
      model_id: modelId.trim() || null,
    });
  };
  const restart = () => {
    setJobId(null);
    setDraft(null);
    recheck.reset();
    start.reset();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="normalize-dialog" className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <Wand2 className="size-4 text-primary" aria-hidden="true" />
            {t("v2.normalize.title")}
          </DialogTitle>
          <DialogDescription className="text-xs">{t("v2.normalize.intro")}</DialogDescription>
        </DialogHeader>

        {!jobId && (
          <div className="space-y-3">
            <p className="flex items-start gap-2 rounded-md border border-border bg-secondary p-2.5 text-xs">
              <MessageSquareText
                className="mt-0.5 size-3.5 shrink-0 text-primary"
                aria-hidden="true"
              />
              {t("v2.normalize.cost")}
            </p>
            {isEmpty && (
              <p role="alert" className="text-xs text-destructive">
                {t("v2.normalize.emptyScript")}
              </p>
            )}
            {connections.isSuccess && chatConnections.length === 0 ? (
              <p role="alert" className="text-xs text-warning">
                {t("v2.normalize.noConnection")}
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor={`${idPrefix}-conn`} className="text-xs font-medium">
                    {t("v2.normalize.connection")}
                  </label>
                  <select
                    id={`${idPrefix}-conn`}
                    className={fieldClass}
                    value={selectedConnection}
                    onChange={(event) => setConnectionId(event.target.value)}
                    disabled={!connections.isSuccess}
                  >
                    {chatConnections.map((connection) => (
                      <option key={connection.id} value={connection.id}>
                        {connection.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor={`${idPrefix}-model`} className="text-xs font-medium">
                    {t("v2.normalize.model")}
                  </label>
                  <input
                    id={`${idPrefix}-model`}
                    className={cn(fieldClass, "font-mono")}
                    value={modelId}
                    maxLength={128}
                    onChange={(event) => setModelId(event.target.value)}
                  />
                </div>
              </div>
            )}
            {start.isError && (
              <p role="alert" className="text-xs text-destructive">
                {t("v2.normalize.startFailed", { message: start.error.message })}
              </p>
            )}
            <Button
              type="button"
              size="sm"
              onClick={begin}
              disabled={isEmpty || !selectedConnection || start.isPending}
            >
              {start.isPending ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Wand2 className="size-3.5" aria-hidden="true" />
              )}
              {start.isPending ? t("v2.normalize.starting") : t("v2.normalize.start")}
            </Button>
          </div>
        )}

        {jobId && !finished && (
          <div
            role="status"
            className="flex items-center gap-2 text-sm"
            data-testid="normalize-progress"
          >
            <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
            {job.isError
              ? t("v2.normalize.pollFailed", { message: job.error.message })
              : !current || current.state === "queued"
                ? t("v2.normalize.queued")
                : current.progress_total > 0
                  ? t("v2.normalize.running", {
                      done: current.progress_done,
                      total: current.progress_total,
                    })
                  : t("v2.normalize.runningUnknown")}
          </div>
        )}

        {current && finished && current.state !== "succeeded" && (
          <div className="space-y-3">
            <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {current.stale
                ? t("v2.normalize.stale")
                : t("v2.normalize.failed", { message: current.error_message ?? "" })}
            </p>
            <Button type="button" size="sm" variant="outline" onClick={restart}>
              <RotateCcw className="size-3.5" aria-hidden="true" />
              {t("v2.normalize.restart")}
            </Button>
          </div>
        )}

        {current?.state === "succeeded" && draft !== null && (
          <div className="space-y-3" data-testid="normalize-review">
            <p
              role="status"
              className={cn(
                "flex items-start gap-2 text-xs",
                errorCount === 0 ? "text-success" : "text-warning",
              )}
            >
              {errorCount === 0 ? (
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                {errorCount === 0
                  ? t("v2.normalize.reviewValid")
                  : t("v2.normalize.reviewInvalid", { count: errorCount })}{" "}
                <span className="text-muted-foreground">
                  {t("v2.normalize.requests", { count: current.requests })}
                </span>
              </span>
            </p>
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor={`${idPrefix}-original`} className="text-xs font-medium">
                  {t("v2.normalize.original")}
                </label>
                <textarea
                  id={`${idPrefix}-original`}
                  readOnly
                  rows={16}
                  value={sourceContent}
                  className={cn(
                    fieldClass,
                    "font-mono text-xs leading-relaxed text-muted-foreground",
                  )}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${idPrefix}-draft`} className="text-xs font-medium">
                  {t("v2.normalize.draft")}
                </label>
                <textarea
                  id={`${idPrefix}-draft`}
                  ref={draftRef}
                  rows={16}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  className={cn(fieldClass, "font-mono text-xs leading-relaxed")}
                />
              </div>
            </div>
            {issues.length > 0 && (
              <ScriptIssueList
                issues={issues}
                onSelectLine={(line) => selectTextareaLine(draftRef.current, line)}
              />
            )}
            {recheck.isError && (
              <p role="alert" className="text-xs text-destructive">
                {t("v2.validateFailed", { message: recheck.error.message })}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" onClick={() => onUseDraft(draft)}>
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                {t("v2.normalize.use")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={recheck.isPending}
                onClick={() => recheck.mutate(draft)}
              >
                {recheck.isPending && (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                )}
                {t("v2.normalize.recheck")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={restart}>
                <RotateCcw className="size-3.5" aria-hidden="true" />
                {t("v2.normalize.restart")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("v2.normalize.useHint")}</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
