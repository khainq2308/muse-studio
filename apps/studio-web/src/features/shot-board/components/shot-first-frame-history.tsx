import { History, LoaderCircle } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { TakeMedia } from "@/components/shared/take-media";
import { useShotFirstFrameHistory, useUpdateShot } from "@/features/shot-board/api";
import type { ProjectShot } from "@/features/shot-board/state";
import { FRAME_PREVIEW_MAX_BYTES } from "@/features/shot-board/takes";
import { actionErrorMessage } from "@/lib/api/errors";
import { formatDateTime } from "@/lib/i18n/formatters";
import { useSessionStore } from "@/lib/stores/session-store";

/**
 * Every first frame the shot has had (its succeeded first-frame jobs, newest first), with the one
 * in use marked; "Use this frame" puts an older one back. Restoring is a shot edit: no image is
 * spent and nothing is deleted.
 */
export function ShotFirstFrameHistory({
  projectId,
  shot,
}: {
  projectId: string;
  shot: ProjectShot;
}) {
  const { t, i18n } = useTranslation("shot-board");
  const idPrefix = useId();
  const adminToken = useSessionStore((state) => state.adminToken);
  const [open, setOpen] = useState(false);
  const history = useShotFirstFrameHistory(projectId, shot.id);
  const update = useUpdateShot(projectId);

  const frames = useMemo(() => {
    const seen = new Set<string>();
    return (history.data?.items ?? []).flatMap((job) => {
      if (job.state !== "succeeded" || !job.result_asset_id || seen.has(job.result_asset_id))
        return [];
      seen.add(job.result_asset_id);
      return [
        { assetId: job.result_asset_id, at: job.finished_at ?? job.created_at, prompt: job.prompt },
      ];
    });
  }, [history.data]);
  // One frame (the one in use) is no history yet.
  if (frames.length < 2) return null;

  const restoring = update.isPending ? update.variables?.update.first_frame_asset_id : undefined;
  return (
    <section className="rounded-xl border border-border" data-testid="first-frame-history">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${idPrefix}-list`}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium focus-ring"
      >
        <History className="size-4 text-muted-foreground" aria-hidden="true" />
        {t("frameHistory.title", { count: frames.length })}
      </button>
      {open && (
        <div id={`${idPrefix}-list`} className="space-y-2 border-t border-border p-3">
          <p className="text-xs text-muted-foreground">{t("frameHistory.intro")}</p>
          <ul className="grid grid-cols-2 gap-2">
            {frames.map((frame, index) => {
              const current = frame.assetId === shot.first_frame_asset_id;
              return (
                <li key={frame.assetId} data-testid={`first-frame-version-${frame.assetId}`}>
                  <TakeMedia
                    assetId={frame.assetId}
                    label={t("frameHistory.versionOf", { number: frames.length - index })}
                    maxBytes={FRAME_PREVIEW_MAX_BYTES}
                    variant="frame"
                  />
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("frameHistory.version", { number: frames.length - index })} ·{" "}
                    {formatDateTime(frame.at, undefined, i18n.language)}
                  </p>
                  {current ? (
                    <p className="mt-1 text-xs font-medium text-success">
                      {t("frameHistory.current")}
                    </p>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-1 h-7 px-2 text-xs"
                      disabled={update.isPending}
                      onClick={() =>
                        update.mutate({
                          shotId: shot.id,
                          update: { first_frame_asset_id: frame.assetId },
                        })
                      }
                    >
                      {restoring === frame.assetId && (
                        <LoaderCircle className="animate-spin" aria-hidden="true" />
                      )}
                      {t("frameHistory.use")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {update.isError && (
            <p role="alert" className="text-xs text-destructive">
              {actionErrorMessage(update.error, adminToken, t("frameHistory.action"))}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
