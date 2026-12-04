import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageGenerationControl } from "@/components/shared/image-generation-control";
import { useConnections } from "@/entities/connection/api";
import { useReferenceImageJob, useStartShotFirstFrameImage } from "@/entities/reference-image/api";
import {
  DEFAULT_IMAGE_MODEL,
  withDirectorNote,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";
import type { ProjectShot } from "@/features/shot-board/state";
import { actionErrorMessage } from "@/lib/api/errors";
import { queryKeys } from "@/lib/api/queryKeys";
import { useSessionStore } from "@/lib/stores/session-store";

interface ShotFirstFrameGeneratorProps {
  projectId: string;
  shot: ProjectShot;
  /** The connection chosen in the generation settings, preselected when it can render images. */
  preferredConnectionId: string;
  /** The shot's newest first-frame job as the server reports it (e.g. from a batch, or after a reload). */
  serverJob?: ReferenceImageJob;
}

/**
 * "Generate first frame" for a shot (ADR-020): one still from the shot's framing and the Story
 * Bible references of its cast, location and props; it becomes the shot's first frame, so the
 * next video of the shot starts from it. A shot chained to the previous one takes its first
 * frame from that shot instead.
 */
export function ShotFirstFrameGenerator({
  projectId,
  shot,
  preferredConnectionId,
  serverJob,
}: ShotFirstFrameGeneratorProps) {
  const { t } = useTranslation("shot-board");
  const queryClient = useQueryClient();
  const adminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const connections = useConnections();
  const start = useStartShotFirstFrameImage(projectId);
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
  const chained = shot.continuity_mode === "frame_chain" && Boolean(shot.previous_shot_id);

  useEffect(() => {
    if (!start.data || start.data.id === jobId) return;
    setJobId(start.data.id);
    // The stage's "rendering" markers read the project's job list.
    void queryClient.invalidateQueries({
      queryKey: queryKeys.referenceImageJobs(sessionVersion, projectId, "shot_first_frame"),
    });
  }, [jobId, projectId, queryClient, sessionVersion, start.data]);

  useEffect(() => {
    const done = job.data;
    if (!done || done.state !== "succeeded" || handledJob.current === done.id) return;
    handledJob.current = done.id;
    void queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(sessionVersion, projectId),
    });
  }, [job.data, projectId, queryClient, sessionVersion]);

  return (
    <ImageGenerationControl
      projectId={projectId}
      buttonLabel={
        shot.first_frame_asset_id ? t("firstFrame.regenerate") : t("firstFrame.generate")
      }
      confirmTitle={t("firstFrame.title", { title: shot.title })}
      summary={
        <>
          <p>{t("firstFrame.summary")}</p>
          {shot.first_frame_asset_id && <p className="mt-1.5">{t("firstFrame.replaces")}</p>}
        </>
      }
      connections={connections.isError ? [] : imageConnections}
      preferredConnectionId={preferredConnectionId}
      defaultModel={DEFAULT_IMAGE_MODEL}
      disabledReason={chained ? t("firstFrame.chained") : null}
      isStarting={start.isPending}
      startError={
        start.error ? actionErrorMessage(start.error, adminToken, t("firstFrame.action")) : null
      }
      job={job.data ?? serverJob}
      failureNote={shot.first_frame_asset_id ? t("firstFrame.failedKept") : null}
      onStart={(connectionId, modelId) =>
        start.mutate(shot.id, { connection_id: connectionId, model_id: modelId })
      }
      onRetry={(failed, note) =>
        start.mutate(shot.id, {
          connection_id: failed.connection_id,
          model_id: failed.model_id,
          prompt: note ? withDirectorNote(failed.prompt, note) : null,
        })
      }
    />
  );
}
