import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ImageGenerationControl } from "@/components/shared/image-generation-control";
import { useConnections } from "@/entities/connection/api";
import { useReferenceImageJob, useStartBibleReferenceImage } from "@/entities/reference-image/api";
import { DEFAULT_IMAGE_MODEL, withDirectorNote } from "@/entities/reference-image/state";
import { actionErrorMessage } from "@/lib/api/errors";
import { queryKeys } from "@/lib/api/queryKeys";
import { useSessionStore } from "@/lib/stores/session-store";

export interface BibleReferenceLabels {
  button: string;
  confirmTitle: string;
  summary: string;
  /** Names the action in error messages ("generate a reference image"). */
  action: string;
}

interface BibleReferenceGeneratorProps {
  projectId: string;
  codeName: string;
  /** Called once with the new asset; the backend already appended it to the entry. */
  onGenerated: (assetId: string) => void;
  labels: BibleReferenceLabels;
}

/**
 * "Generate reference image" for a saved character, location or prop (ADR-020): one image from
 * the entry's locked traits with the connection's image model, appended to its references.
 * Shared by the Story Bible editor and the props stage; each passes its own labels.
 */
export function BibleReferenceGenerator({
  projectId,
  codeName,
  onGenerated,
  labels,
}: BibleReferenceGeneratorProps) {
  const queryClient = useQueryClient();
  const adminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const connections = useConnections();
  const start = useStartBibleReferenceImage(projectId);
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
    if (start.data && start.data.id !== jobId) setJobId(start.data.id);
  }, [jobId, start.data]);

  useEffect(() => {
    const done = job.data;
    if (!done || done.state !== "succeeded" || !done.result_asset_id) return;
    if (handledJob.current === done.id) return;
    handledJob.current = done.id;
    onGenerated(done.result_asset_id);
    void queryClient.invalidateQueries({
      queryKey: queryKeys.storyBible(sessionVersion, projectId),
    });
  }, [job.data, onGenerated, projectId, queryClient, sessionVersion]);

  return (
    <ImageGenerationControl
      projectId={projectId}
      buttonLabel={labels.button}
      confirmTitle={labels.confirmTitle}
      summary={labels.summary}
      connections={connections.isError ? [] : imageConnections}
      defaultModel={DEFAULT_IMAGE_MODEL}
      isStarting={start.isPending}
      startError={start.error ? actionErrorMessage(start.error, adminToken, labels.action) : null}
      job={job.data}
      onStart={(connectionId, modelId) =>
        start.mutate(codeName, { connection_id: connectionId, model_id: modelId })
      }
      onRetry={(failed, note) =>
        start.mutate(codeName, {
          connection_id: failed.connection_id,
          model_id: failed.model_id,
          prompt: note ? withDirectorNote(failed.prompt, note) : null,
          reference_asset_ids: failed.reference_asset_ids,
        })
      }
    />
  );
}
