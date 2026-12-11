import { Link } from "@tanstack/react-router";
import { Camera, LoaderCircle, MapPinned } from "lucide-react";
import { useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import { SetPlanThumbnail } from "@/components/shared/set-plan-thumbnail";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { locationSet, shotCamera } from "@/entities/story-bible/set-target";
import { useUpdateShot } from "@/features/shot-board/api";
import type { ProjectShot } from "@/features/shot-board/state";
import { actionErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";

interface ShotSetCameraProps {
  projectId: string;
  shot: ProjectShot;
  /** The shot's location entry (its set design is read from it). */
  location: StoryBibleEntity | undefined;
}

/**
 * The camera of the location's set the shot is taken from (`set_camera_id`). Its approved view
 * then sets the room of the first frame and its sentence replaces the location's own layout; with
 * no camera the first frame uses the location's references as before.
 */
export function ShotSetCamera({ projectId, shot, location }: ShotSetCameraProps) {
  const { t } = useTranslation("shot-board");
  const selectId = useId();
  const adminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const update = useUpdateShot(projectId);
  const { reset } = update;
  // An error of the previous admin session means nothing in this one.
  useEffect(() => reset(), [reset, sessionVersion]);
  if (!location) return null;

  const set = locationSet(location);
  const camera = shotCamera(shot, set);
  // While the choice is saved the select shows it (the shot list still has the old one).
  const pendingValue = update.isPending
    ? (update.variables?.update.set_camera_id ?? "")
    : undefined;
  const chained = shot.continuity_mode === "frame_chain" && Boolean(shot.previous_shot_id);
  const stageLink = (
    <Link
      to="/projects/$projectId/$module"
      params={{ projectId, module: "set-design" }}
      search={{ set: location.code_name, cam: camera?.id }}
      className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
    >
      <MapPinned className="size-3.5" aria-hidden="true" />
      {t("setCamera.open")}
    </Link>
  );

  return (
    <section
      data-testid="shot-set-camera"
      aria-label={t("setCamera.title")}
      className="mt-3 space-y-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-strong)] p-3"
    >
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Camera className="size-3.5" aria-hidden="true" />
        {t("setCamera.title")}
      </h4>
      {set.cameras.length === 0 ? (
        <>
          <p className="text-xs text-muted-foreground">
            {t("setCamera.none", { location: location.display_name })}
          </p>
          {stageLink}
        </>
      ) : (
        <>
          <SetPlanThumbnail
            planAssetId={set.floorPlanAssetId}
            cameras={set.cameras}
            highlightId={camera?.id}
            label={t("setCamera.planLabel", {
              location: location.display_name,
              camera: camera?.label ?? t("setCamera.noCamera"),
            })}
            className="w-full"
          />
          <label htmlFor={selectId} className="sr-only">
            {t("setCamera.title")}
          </label>
          <div className="flex items-center gap-2">
            <select
              id={selectId}
              data-testid="shot-set-camera-select"
              className="min-w-0 flex-1 rounded-lg border border-input bg-background px-2 py-1.5 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              value={pendingValue ?? camera?.id ?? ""}
              aria-busy={update.isPending}
              onChange={(event) => {
                // Kept enabled so keyboard focus stays; a second change waits for the first.
                if (update.isPending) return;
                update.mutate({
                  shotId: shot.id,
                  update: { set_camera_id: event.target.value || null },
                });
              }}
            >
              <option value="">{t("setCamera.noCamera")}</option>
              {set.cameras.map((c) => (
                <option key={c.id} value={c.id}>
                  {t("setCamera.option", {
                    label: c.label,
                    state: c.viewApproved
                      ? t("setCamera.state.approved")
                      : c.viewAssetId
                        ? t("setCamera.state.pending")
                        : t("setCamera.state.missing"),
                  })}
                </option>
              ))}
            </select>
            {update.isPending && (
              <LoaderCircle
                className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                aria-hidden="true"
              />
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {chained
              ? t("setCamera.hintChained")
              : !camera
                ? t("setCamera.hintNone")
                : camera.viewApproved
                  ? t("setCamera.hintApproved", { label: camera.label })
                  : t("setCamera.hintUnapproved", { label: camera.label })}
          </p>
          {stageLink}
        </>
      )}
      {update.error && (
        <p role="alert" className="text-xs text-destructive">
          {actionErrorMessage(update.error, adminToken, t("setCamera.action"))}
        </p>
      )}
    </section>
  );
}
