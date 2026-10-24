import { ArrowRight, Dot, ImageOff } from "lucide-react";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import { shotGenerationLabel, shotLabel, type ProjectShot } from "@/features/shot-board/state";
import { FRAME_PREVIEW_MAX_BYTES } from "@/features/shot-board/takes";
import { filterSceneGroups, formatSeconds, type ShotFilter } from "@/features/shot-board/workspace";
import { useMediaAspect } from "@/lib/media/aspect";
import { cn } from "@/lib/utils";

interface ShotStoryboardProps {
  shots: readonly ProjectShot[];
  /** The shot open in the focus layout, marked as current. */
  selectedShotId?: string;
  filter: ShotFilter;
  onOpen: (shotId: string) => void;
}

/**
 * Every shot as a storyboard, scene by scene: the selected take's last frame large, and an arrow
 * where a shot's first frame is chained from the shot before it.
 */
export function ShotStoryboard({ shots, selectedShotId, filter, onOpen }: ShotStoryboardProps) {
  const aspect = useMediaAspect();
  const groups = filterSceneGroups(shots, filter);

  if (groups.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
        No shots match this filter.
      </p>
    );
  }

  return (
    <div className="space-y-8" data-testid="shot-storyboard">
      {groups.map((group) => {
        const seconds = group.shots.reduce(
          (sum, shot) => sum + (Number.isFinite(shot.duration_seconds) ? shot.duration_seconds : 0),
          0,
        );
        return (
          <section key={group.sceneId} aria-label={`Scene ${group.sceneId} storyboard`}>
            <h3 className="mb-3 flex flex-wrap items-baseline gap-3">
              <span className="text-base font-semibold break-all">Scene {group.sceneId}</span>
              <span className="font-mono text-xs text-muted-foreground">
                {group.shots.length} {group.shots.length === 1 ? "shot" : "shots"} ·{" "}
                {formatSeconds(seconds)}
              </span>
            </h3>
            <ol className="flex flex-wrap items-center gap-y-4">
              {group.shots.map((shot, index) => {
                const next = group.shots[index + 1];
                const chained =
                  next?.previous_shot_id === shot.id && next.continuity_mode === "frame_chain";
                const hasFrame = Boolean(shot.selected_take_id && shot.last_frame_asset_id);
                return (
                  <li key={shot.id} className="flex items-center">
                    <button
                      type="button"
                      onClick={() => onOpen(shot.id)}
                      aria-current={shot.id === selectedShotId ? "true" : undefined}
                      className={cn(
                        "group relative block overflow-hidden rounded-2xl border bg-media-well text-left transition-transform hover:-translate-y-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        aspect.portrait ? "w-40" : "w-72",
                        hasFrame ? "border-white/10" : "border-dashed border-border bg-transparent",
                      )}
                      style={{ aspectRatio: aspect.ratio }}
                    >
                      {hasFrame ? (
                        <TakeMedia
                          assetId={shot.last_frame_asset_id}
                          label={`${shotLabel(shot)} storyboard frame`}
                          maxBytes={FRAME_PREVIEW_MAX_BYTES}
                          variant="cover"
                        />
                      ) : (
                        <span className="absolute inset-0 flex items-center justify-center text-muted-foreground">
                          <ImageOff className="size-5" aria-hidden="true" />
                        </span>
                      )}
                      <span className="absolute top-2 left-2 rounded-md bg-black/55 px-1.5 font-mono text-xs font-semibold text-white">
                        <span className="sr-only">Shot </span>
                        {String(shot.sequence_index).padStart(2, "0")}
                      </span>
                      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-2.5 pt-8 text-white">
                        <span className="line-clamp-2 block text-xs font-medium">
                          {shot.title.trim() || shotLabel(shot)}
                        </span>
                        <span className="mt-1 flex items-center font-mono text-xs text-white/70">
                          {shotGenerationLabel(shot.generation_state)}
                          <Dot className="size-3" aria-hidden="true" />
                          {formatSeconds(shot.duration_seconds)}
                        </span>
                      </span>
                    </button>
                    {next && (
                      <span
                        className={cn(
                          "mx-2 flex w-6 justify-center",
                          chained ? "text-foreground" : "text-transparent",
                        )}
                        title={chained ? "Last frame continues into the next shot" : undefined}
                      >
                        <ArrowRight className="size-4" aria-hidden="true" />
                        {chained && <span className="sr-only">Frame chained to the next shot</span>}
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
