import { Clapperboard, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useUpdateShot } from "@/features/shot-board/api";
import type { ProjectShot } from "@/features/shot-board/state";
import { actionErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";

interface ShotSceneMasterProps {
  projectId: string;
  shot: ProjectShot;
  /** The shot of the same scene whose first frame is the master frame, if any. */
  sceneMaster: ProjectShot | undefined;
}

/**
 * Marks the shot's first frame as its scene's master frame: the other first frames of the scene
 * are then rendered with it as their set reference and checked against it.
 */
export function ShotSceneMaster({ projectId, shot, sceneMaster }: ShotSceneMasterProps) {
  const { t } = useTranslation("shot-board");
  const adminToken = useSessionStore((state) => state.adminToken);
  const update = useUpdateShot(projectId);
  if (!shot.first_frame_asset_id) return null;

  const isMaster = shot.is_scene_master;
  const otherMaster = sceneMaster && sceneMaster.id !== shot.id ? sceneMaster : undefined;
  return (
    <section
      data-testid="shot-scene-master"
      aria-label={t("sceneMaster.title")}
      className="mt-3 space-y-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-strong)] p-3"
    >
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Clapperboard className="size-3.5" aria-hidden="true" />
        {t("sceneMaster.title")}
      </h4>
      <p className="text-xs text-muted-foreground">
        {isMaster
          ? t("sceneMaster.isMaster")
          : otherMaster
            ? t("sceneMaster.usesMaster", { title: otherMaster.title })
            : t("sceneMaster.none")}
      </p>
      <Button
        type="button"
        size="sm"
        variant={isMaster ? "ghost" : "outline"}
        disabled={update.isPending}
        onClick={() => update.mutate({ shotId: shot.id, update: { is_scene_master: !isMaster } })}
      >
        {update.isPending && <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />}
        {isMaster ? t("sceneMaster.unset") : t("sceneMaster.set")}
      </Button>
      {update.error && (
        <p role="alert" className="text-xs text-destructive">
          {actionErrorMessage(update.error, adminToken, t("sceneMaster.action"))}
        </p>
      )}
    </section>
  );
}
