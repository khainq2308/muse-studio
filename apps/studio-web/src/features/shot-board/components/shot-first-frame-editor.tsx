import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Eraser } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ImageGenerationControl } from "@/components/shared/image-generation-control";
import { TakeMedia } from "@/components/shared/take-media";
import { useConnections } from "@/entities/connection/api";
import { useEditShotFirstFrame, useReferenceImageJob } from "@/entities/reference-image/api";
import { DEFAULT_IMAGE_MODEL } from "@/entities/reference-image/state";
import type { ProjectShot } from "@/features/shot-board/state";
import { FRAME_PREVIEW_MAX_BYTES } from "@/features/shot-board/takes";
import { actionErrorMessage } from "@/lib/api/errors";
import { queryKeys } from "@/lib/api/queryKeys";
import { useMediaAspect } from "@/lib/media/aspect";
import { useSessionStore } from "@/lib/stores/session-store";

/** One editor is open at a time (the selected shot's), so a fixed id stays unique. */
const INSTRUCTION_ID = "first-frame-edit-instruction";
const MIN_INSTRUCTION = 3;
const MAX_INSTRUCTION = 600;
/** A region smaller than this share of the frame is a click, not a box. */
const MIN_REGION = 0.02;

interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/**
 * "Edit first frame" for a shot that has one: say the one change, optionally drag a box around
 * where it goes, and the frame is redrawn with everything else kept (muse.ai has no inpainting;
 * the server sends the frame back with a red-boxed copy). The new frame replaces the old one,
 * which stays as an asset. Spends one image, confirmed like every image generation.
 */
export function ShotFirstFrameEditor({
  projectId,
  shot,
  preferredConnectionId,
}: {
  projectId: string;
  shot: ProjectShot;
  preferredConnectionId: string;
}) {
  const { t } = useTranslation("shot-board");
  const idPrefix = useId();
  const aspect = useMediaAspect();
  const queryClient = useQueryClient();
  const adminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const connections = useConnections();
  const edit = useEditShotFirstFrame(projectId);
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [region, setRegion] = useState<Region | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useReferenceImageJob(projectId, jobId);
  const handledJob = useRef<string | null>(null);

  const imageConnections = useMemo(
    () =>
      connections.data
        ?.filter((c) => c.provider_type === "muse2api" && c.enabled)
        .map((c) => ({ id: c.id, name: c.name })),
    [connections.data],
  );

  useEffect(() => {
    if (!edit.data || edit.data.id === jobId) return;
    setJobId(edit.data.id);
    void queryClient.invalidateQueries({
      queryKey: queryKeys.referenceImageJobs(sessionVersion, projectId, "shot_first_frame"),
    });
  }, [edit.data, jobId, projectId, queryClient, sessionVersion]);

  useEffect(() => {
    const done = job.data;
    if (!done || done.state !== "succeeded" || handledJob.current === done.id) return;
    handledJob.current = done.id;
    setRegion(null);
    void queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(sessionVersion, projectId),
    });
  }, [job.data, projectId, queryClient, sessionVersion]);

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: clamp((event.clientX - box.left) / box.width),
      y: clamp((event.clientY - box.top) / box.height),
    };
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = point(event);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    const end = point(event);
    setRegion({
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      w: Math.abs(end.x - start.x),
      h: Math.abs(end.y - start.y),
    });
  };
  const onPointerUp = () => {
    drag.current = null;
    setRegion((current) =>
      current && current.w >= MIN_REGION && current.h >= MIN_REGION ? current : null,
    );
  };

  const text = instruction.trim();
  const request = (connectionId: string, modelId: string, extra = "") => ({
    connection_id: connectionId,
    model_id: modelId,
    // A retry's note refines the same change.
    instruction: (extra.trim() ? `${text}; ${extra.trim()}` : text).slice(0, MAX_INSTRUCTION),
    region: region
      ? {
          x: Number(region.x.toFixed(4)),
          y: Number(region.y.toFixed(4)),
          w: Number(region.w.toFixed(4)),
          h: Number(region.h.toFixed(4)),
        }
      : null,
  });

  return (
    <section className="rounded-xl border border-border" data-testid="first-frame-editor">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${idPrefix}-body`}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-medium focus-ring"
      >
        {t("frameEdit.title")}
        <ChevronDown
          className={`size-4 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div id={`${idPrefix}-body`} className="space-y-3 border-t border-border p-3">
          <p className="text-xs text-muted-foreground">{t("frameEdit.intro")}</p>
          <div
            role="img"
            aria-label={
              region
                ? t("frameEdit.regionSet", {
                    x: Math.round(region.x * 100),
                    y: Math.round(region.y * 100),
                    w: Math.round(region.w * 100),
                    h: Math.round(region.h * 100),
                  })
                : t("frameEdit.regionHint")
            }
            data-testid="first-frame-editor-canvas"
            className="relative w-full cursor-crosshair touch-none overflow-hidden rounded-lg bg-media-well select-none"
            style={{ aspectRatio: aspect.ratio }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <TakeMedia
              assetId={shot.first_frame_asset_id}
              label={t("frames.firstOf", { label: shot.title })}
              maxBytes={FRAME_PREVIEW_MAX_BYTES}
              variant="cover"
            />
            {region && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute border-2 border-rec bg-rec/10"
                style={{
                  left: `${region.x * 100}%`,
                  top: `${region.y * 100}%`,
                  width: `${region.w * 100}%`,
                  height: `${region.h * 100}%`,
                }}
              />
            )}
          </div>
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{region ? t("frameEdit.regionOn") : t("frameEdit.regionOff")}</span>
            {region && (
              <button
                type="button"
                onClick={() => setRegion(null)}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-accent hover:text-foreground focus-ring"
              >
                <Eraser className="size-3.5" aria-hidden="true" />
                {t("frameEdit.clearRegion")}
              </button>
            )}
          </div>
          <div className="space-y-1">
            <label htmlFor={INSTRUCTION_ID} className="text-xs font-medium">
              {t("frameEdit.instruction")}
            </label>
            <textarea
              id={INSTRUCTION_ID}
              value={instruction}
              maxLength={MAX_INSTRUCTION}
              rows={2}
              placeholder={t("frameEdit.placeholder")}
              onChange={(event) => setInstruction(event.target.value)}
              className="block w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            />
          </div>
          <ImageGenerationControl
            projectId={projectId}
            buttonLabel={t("frameEdit.submit")}
            confirmTitle={t("frameEdit.confirmTitle", { title: shot.title })}
            summary={
              <>
                <p>{t("frameEdit.confirmChange", { change: text })}</p>
                <p className="mt-1.5">
                  {region ? t("frameEdit.confirmRegion") : t("frameEdit.confirmWhole")}
                </p>
                <p className="mt-1.5">{t("frameEdit.confirmKeeps")}</p>
              </>
            }
            connections={connections.isError ? [] : imageConnections}
            preferredConnectionId={preferredConnectionId}
            defaultModel={DEFAULT_IMAGE_MODEL}
            disabledReason={text.length < MIN_INSTRUCTION ? t("frameEdit.needsInstruction") : null}
            isStarting={edit.isPending}
            startError={
              edit.error ? actionErrorMessage(edit.error, adminToken, t("frameEdit.action")) : null
            }
            job={job.data}
            failureNote={t("firstFrame.failedKept")}
            onStart={(connectionId, modelId) =>
              edit.mutate(shot.id, request(connectionId, modelId))
            }
            onRetry={(failed, note) =>
              edit.mutate(shot.id, request(failed.connection_id, failed.model_id, note ?? ""))
            }
          />
        </div>
      )}
    </section>
  );
}
