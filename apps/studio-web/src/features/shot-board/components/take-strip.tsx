import {
  CheckCircle2,
  Flag,
  Link2,
  Link2Off,
  FlagOff,
  Info,
  LoaderCircle,
  Pause,
  Play,
  Square,
  Star,
  UserCheck,
  UserX,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StateBadge } from "@/features/shot-board/components/shot-badges";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import {
  FRAME_PREVIEW_MAX_BYTES,
  parseTakeCreatedAt,
  takeLabel,
  type ShotTake,
} from "@/features/shot-board/takes";
import { formatTimecode } from "@/features/shot-board/workspace";
import { formatDateTime } from "@/lib/i18n/formatters";
import { useMediaAspect } from "@/lib/media/aspect";
import { useVideoClock } from "@/lib/media/use-video-clock";
import { cn } from "@/lib/utils";

interface TakeStripProps {
  takes: readonly ShotTake[];
  /** True while a continuity form is open: the focused take stays put until it closes. */
  locked?: boolean;
  focusedTakeId: string | null;
  /** Choosing takes for A/B compare: tiles show their A/B checkbox. */
  compareMode?: boolean;
  /** Take IDs chosen for A/B compare (at most two, in A/B order). */
  compareIds: readonly string[];
  onFocus: (takeId: string) => void;
  onToggleCompare: (takeId: string) => void;
  /** Extra tiles after the takes: the new-take tile and the A/B toggle. */
  trailing?: ReactNode;
}

/** Every take of the shot under the viewer, as small frames; the focused one is shown large. */
export function TakeStrip({
  locked = false,
  takes,
  focusedTakeId,
  compareMode = false,
  compareIds,
  onFocus,
  onToggleCompare,
  trailing,
}: TakeStripProps) {
  const { t } = useTranslation("shot-board");
  const aspect = useMediaAspect();
  return (
    <ul
      className="flex max-w-full items-end justify-center-safe gap-2.5 overflow-x-auto px-1 pt-1 pb-1"
      aria-label={t("takes.strip")}
    >
      {takes.map((take) => {
        const label = takeLabel(take);
        const focused = take.id === focusedTakeId;
        const compareIndex = compareIds.indexOf(take.id);
        const inCompare = compareIndex >= 0;
        return (
          <li
            key={take.id}
            data-testid={`take-${take.id}`}
            className="flex shrink-0 flex-col items-center gap-1"
          >
            <button
              type="button"
              onClick={() => onFocus(take.id)}
              disabled={locked && !focused}
              title={locked && !focused ? t("takes.closeFormFirst") : undefined}
              aria-pressed={focused}
              aria-label={t("takes.show", { label })}
              aria-describedby={`${take.id}-state`}
              className={cn(
                "relative block overflow-hidden rounded-lg border-2 bg-media-well transition-transform hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40 disabled:hover:translate-y-0",
                aspect.portrait ? "w-12" : "w-24",
                focused ? "border-primary" : "border-transparent",
              )}
              style={{ aspectRatio: aspect.ratio }}
            >
              <TakeMedia
                assetId={take.last_frame_asset_id}
                label={t("frames.lastOf", { label })}
                maxBytes={FRAME_PREVIEW_MAX_BYTES}
                variant="cover"
              />
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent pt-3 pb-0.5 text-center font-mono text-xs font-semibold text-white"
              >
                T{take.take_number}
              </span>
              {take.is_selected && (
                <Star
                  className="absolute top-1 right-1 size-3 fill-white text-white"
                  aria-hidden="true"
                />
              )}
              {take.continuity_flagged && (
                <Flag className="absolute top-1 left-1 size-3 text-warning" aria-hidden="true" />
              )}
            </button>
            <span id={`${take.id}-state`} className="sr-only">
              {[
                take.is_selected && t("takes.selected"),
                take.continuity_flagged && t("takes.flagged"),
              ]
                .filter(Boolean)
                .join(", ")}
            </span>
            {compareMode && (
              <label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={inCompare}
                  disabled={!inCompare && compareIds.length >= 2}
                  onChange={() => onToggleCompare(take.id)}
                  className="size-3.5"
                  aria-label={t("takes.compareToggle", { label })}
                />
                {inCompare ? (compareIndex === 0 ? "A" : "B") : "A/B"}
              </label>
            )}
          </li>
        );
      })}
      {trailing}
    </ul>
  );
}

interface TakeDetailProps {
  take: ShotTake;
  previewOpen: boolean;
  busy: boolean;
  actionsEnabled: boolean;
  onTogglePreview: () => void;
  onSelect: () => void;
  onFlag: () => void;
  onClearFlag: () => void;
  /** Shot length and project frame rate for the transport timecode. */
  durationSeconds?: number;
  fps?: number;
  /** The playing video in the viewer, driven by this transport. */
  video?: HTMLVideoElement | null;
  /** The continuity flag form, when open for this take. */
  children?: ReactNode;
  /** Measures (again) whether the take starts from its first frame; free, local on the server. */
  onCheckSeam?: () => void;
  seamChecking?: boolean;
  /** Why the last seam check failed, e.g. the take was rendered without a first frame. */
  seamError?: string | null;
  /** Checks frames inside the take against the characters' references (chat turns, no generation). */
  onCheckClip?: () => void;
  clipChecking?: boolean;
  clipError?: string | null;
  /** Why the clip check cannot start, e.g. no muse2api connection. */
  clipDisabledReason?: string | null;
}

const SEAM_TONE = {
  match: "border border-success/30 bg-success/10 text-success",
  review: "border border-warning/30 bg-warning/10 text-warning",
  drift: "border border-destructive/30 bg-destructive/10 text-destructive",
} as const;

/** Whether the take starts from the still it was conditioned on (none when not measured). */
function SeamBadge({ take }: { take: ShotTake }) {
  const { t } = useTranslation("shot-board");
  const verdict = take.seam_verdict;
  if (!verdict || take.seam_similarity == null) return null;
  const Icon = verdict === "drift" ? Link2Off : Link2;
  return (
    <span title={t("takes.seam.hint", { score: take.seam_similarity.toFixed(2) })}>
      <StateBadge tone={SEAM_TONE[verdict]} testId="take-seam-badge">
        <Icon className="size-3.5" aria-hidden="true" />
        {t(`takes.seam.${verdict}`)}
      </StateBadge>
    </span>
  );
}

function ClipBadge({ take }: { take: ShotTake }) {
  const { t } = useTranslation("shot-board");
  const check = take.clip_check;
  if (!check || check.state !== "done" || !check.verdict) return null;
  const Icon = check.verdict === "pass" ? UserCheck : UserX;
  return (
    <StateBadge
      tone={check.verdict === "pass" ? SEAM_TONE.match : SEAM_TONE.review}
      testId="take-clip-badge"
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {t(`takes.clip.${check.verdict}`)}
    </StateBadge>
  );
}

function ClipStatus({ take }: { take: ShotTake }) {
  const { t } = useTranslation("shot-board");
  const check = take.clip_check;
  if (!check) return <p>{t("takes.clip.unchecked")}</p>;
  if (check.state === "failed")
    return <p>{t("takes.clip.failed", { error: check.error ?? "" })}</p>;
  if (check.state === "queued") return <p>{t("takes.clip.queued")}</p>;
  if (check.state === "running") return <p>{t("takes.clip.running")}</p>;
  return <p>{check.verdict ? t(`takes.clip.${check.verdict}`) : t("takes.clip.unchecked")}</p>;
}

/**
 * Actions of the focused take under the viewer (play, select, continuity), with its provenance
 * (created, model, task, account, notes) in an info popover.
 */
export function TakeDetail({
  take,
  previewOpen,
  busy,
  actionsEnabled,
  onTogglePreview,
  onSelect,
  onFlag,
  onClearFlag,
  durationSeconds,
  fps,
  video,
  children,
  onCheckSeam,
  seamChecking = false,
  seamError = null,
  onCheckClip,
  clipChecking = false,
  clipError = null,
  clipDisabledReason = null,
}: TakeDetailProps) {
  const { t } = useTranslation("shot-board");
  const clock = useVideoClock(previewOpen ? video : null);
  const label = takeLabel(take);
  const createdAt = parseTakeCreatedAt(take.created_at);
  const pill = "h-8 rounded-full px-3";
  return (
    <div data-testid={`take-detail-${take.id}`} className="space-y-2.5">
      {/* One transport for the viewer: the video loads only on Play (media rule), then this
          bar drives it (play/pause, scrub, timecode); the video has no native controls. */}
      <div className="mx-auto flex w-full max-w-xl items-center gap-3" data-testid="take-transport">
        <Button
          type="button"
          size="sm"
          className="size-9 shrink-0 rounded-full px-0"
          onClick={previewOpen ? clock.toggle : onTogglePreview}
          aria-label={
            !previewOpen
              ? t("takes.previewNamed", { label })
              : clock.playing
                ? t("takes.pauseNamed", { label })
                : t("takes.playNamed", { label })
          }
          title={
            !previewOpen ? t("takes.preview") : clock.playing ? t("takes.pause") : t("takes.play")
          }
        >
          {previewOpen && clock.playing ? (
            <Pause aria-hidden="true" />
          ) : (
            <Play aria-hidden="true" />
          )}
        </Button>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {formatTimecode(previewOpen ? clock.current : 0, fps)}
        </span>
        {previewOpen ? (
          <input
            type="range"
            min={0}
            max={clock.duration || durationSeconds || 0}
            step={0.01}
            value={clock.current}
            disabled={!clock.duration}
            onChange={(event) => clock.seek(Number(event.target.value))}
            aria-label={t("takes.seek", { label })}
            className="h-1 min-w-0 flex-1 cursor-pointer accent-primary"
          />
        ) : (
          <span aria-hidden="true" className="h-1 min-w-0 flex-1 rounded-full bg-white/15" />
        )}
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {formatTimecode(
            previewOpen && clock.duration ? clock.duration : (durationSeconds ?? 0),
            fps,
          )}
        </span>
        {previewOpen && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="size-8 shrink-0 rounded-full px-0"
            onClick={onTogglePreview}
            aria-expanded={previewOpen}
            aria-label={t("takes.hideNamed", { label })}
            title={t("takes.stop")}
          >
            <Square aria-hidden="true" />
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <span className="font-mono text-xs text-muted-foreground">{label}</span>
        {take.is_selected && (
          <StateBadge
            tone="border border-success/30 bg-success/10 text-success"
            testId="take-selected-badge"
          >
            <CheckCircle2 className="size-3.5" aria-hidden="true" />
            {t("takes.selected")}
          </StateBadge>
        )}
        <SeamBadge take={take} />
        <ClipBadge take={take} />
        {take.continuity_flagged && (
          <StateBadge
            tone="border border-warning/30 bg-warning/10 text-warning"
            testId="take-continuity-badge"
          >
            <Flag className="size-3.5" aria-hidden="true" />
            {t("takes.flagged")}
          </StateBadge>
        )}
        {!take.is_selected && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={pill}
            onClick={onSelect}
            disabled={!actionsEnabled}
            aria-label={t("takes.selectNamed", { label })}
          >
            {busy ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <CheckCircle2 aria-hidden="true" />
            )}
            {t("takes.selectTake")}
          </Button>
        )}
        {take.continuity_flagged && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={pill}
            onClick={onClearFlag}
            disabled={!actionsEnabled}
            aria-label={t("takes.clearFlagNamed", { label })}
          >
            <FlagOff aria-hidden="true" />
            {t("takes.clearFlag")}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={pill}
          data-flag-take={take.id}
          onClick={onFlag}
          disabled={!actionsEnabled}
          aria-label={
            take.continuity_flagged
              ? t("takes.editFlagNamed", { label })
              : t("takes.flagNamed", { label })
          }
        >
          <Flag aria-hidden="true" />
          {take.continuity_flagged ? t("takes.editFlag") : t("takes.flag")}
        </Button>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={cn(pill, "w-8 px-0")}
              aria-label={t("takes.infoNamed", { label })}
              title={t("takes.info")}
            >
              <Info aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-80">
            <dl className="grid gap-2 text-sm" data-testid={`take-info-${take.id}`}>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">{t("takes.created")}</dt>
                <dd className="break-words">
                  {createdAt ? (
                    <time dateTime={createdAt.toISOString()} data-testid="take-created-at">
                      {formatDateTime(createdAt)}
                    </time>
                  ) : (
                    <span data-testid="take-created-at">
                      {take.created_at?.trim() || t("takes.notRecorded")}
                    </span>
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">{t("takes.model")}</dt>
                <dd className="font-medium break-all">{take.model_id}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">{t("takes.task")}</dt>
                <dd className="font-mono text-xs break-all">{take.task_id}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">{t("takes.account")}</dt>
                <dd className="break-all">{take.account_used ?? t("takes.notRecorded")}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">{t("takes.seam.label")}</dt>
                <dd className="space-y-1.5" data-testid="take-seam-info">
                  <p>
                    {take.seam_similarity == null
                      ? t("takes.seam.unmeasured")
                      : t("takes.seam.score", {
                          verdict: t(`takes.seam.${take.seam_verdict ?? "review"}`),
                          score: take.seam_similarity.toFixed(2),
                        })}
                  </p>
                  <p className="text-xs text-muted-foreground">{t("takes.seam.scope")}</p>
                  {onCheckSeam && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 rounded-full px-3 text-xs"
                      onClick={onCheckSeam}
                      disabled={seamChecking}
                    >
                      {seamChecking ? (
                        <LoaderCircle className="animate-spin" aria-hidden="true" />
                      ) : (
                        <Link2 aria-hidden="true" />
                      )}
                      {take.seam_similarity == null
                        ? t("takes.seam.check")
                        : t("takes.seam.recheck")}
                    </Button>
                  )}
                  {seamError && (
                    <p role="alert" className="text-xs text-destructive">
                      {seamError}
                    </p>
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">{t("takes.clip.label")}</dt>
                <dd className="space-y-1.5" data-testid="take-clip-info">
                  <ClipStatus take={take} />
                  {take.clip_check?.state === "done" && take.clip_check.worst_time != null && (
                    <p className="text-xs text-muted-foreground">
                      {t("takes.clip.worst", { time: take.clip_check.worst_time.toFixed(1) })}
                    </p>
                  )}
                  {take.clip_check?.state === "done" &&
                    (take.clip_check.issues ?? []).length > 0 && (
                      <ul className="list-inside list-disc text-xs" data-testid="take-clip-issues">
                        {(take.clip_check.issues ?? []).map((issue) => (
                          <li key={issue} className="break-words">
                            {issue}
                          </li>
                        ))}
                      </ul>
                    )}
                  <p className="text-xs text-muted-foreground">{t("takes.clip.scope")}</p>
                  {onCheckClip && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 rounded-full px-3 text-xs"
                      onClick={onCheckClip}
                      disabled={
                        clipChecking ||
                        Boolean(clipDisabledReason) ||
                        take.clip_check?.state === "queued" ||
                        take.clip_check?.state === "running"
                      }
                    >
                      {clipChecking ||
                      take.clip_check?.state === "queued" ||
                      take.clip_check?.state === "running" ? (
                        <LoaderCircle className="animate-spin" aria-hidden="true" />
                      ) : (
                        <UserCheck aria-hidden="true" />
                      )}
                      {take.clip_check ? t("takes.clip.recheck") : t("takes.clip.check")}
                    </Button>
                  )}
                  {clipDisabledReason && (
                    <p className="text-xs text-muted-foreground">{clipDisabledReason}</p>
                  )}
                  {clipError && (
                    <p role="alert" className="text-xs text-destructive">
                      {clipError}
                    </p>
                  )}
                </dd>
              </div>
            </dl>
          </PopoverContent>
        </Popover>
      </div>
      {take.continuity_flagged && (
        <p className="text-center text-xs text-muted-foreground" data-testid="take-notes">
          <span className="font-medium text-foreground">{t("takes.notes")}:</span>{" "}
          {take.director_notes || t("takes.none")}
        </p>
      )}
      {children}
    </div>
  );
}
