import {
  ChevronLeft,
  ChevronRight,
  Film,
  ImageIcon,
  LoaderCircle,
  Pause,
  Play,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { AspectStage } from "@/components/shared/aspect-stage";
import { TakeMedia } from "@/components/shared/take-media";
import { Button } from "@/components/ui/button";
import { useAudioDurationStore } from "@/features/timeline-editor/audio-duration-store";
import {
  AUDIO_PREVIEW_MAX_BYTES,
  audibleTracks,
  clampVolume,
  elementVolume,
  fadeGain,
  loopPosition,
  type AudioTrackDraft,
} from "@/features/timeline-editor/audio-tracks";
import type { DraftClip } from "@/features/timeline-editor/clip-draft";
import { usePlayhead, type PlayheadStore } from "@/features/timeline-editor/playhead-store";
import {
  clampTime,
  clipRange,
  frameAt,
  mediaWindow,
  stepFrame,
  type SequenceClock,
} from "@/features/timeline-editor/sequence-clock";
import { cuesAt, type SubtitleCue } from "@/features/timeline-editor/subtitles";
import { formatTimecode } from "@/features/timeline-editor/timecode";
import { ApiError } from "@/lib/api/client";
import {
  hasCommandModifier,
  isEditableTarget,
  isImeComposing,
  isInsideOverlay,
  isMediaTarget,
} from "@/lib/keyboard";
import { useMediaAspect } from "@/lib/media/aspect";
import { useAssetMedia } from "@/lib/media/use-asset-media";
import { useObjectUrl } from "@/lib/media/use-object-url";
import { formatNumber } from "@/lib/i18n/formatters";

const FRAME_MAX_BYTES = 20 * 1024 * 1024;
/** Same bound as a take preview (FRONTEND_ARCHITECTURE §5.3). */
export const PLAYER_VIDEO_MAX_BYTES = 200 * 1024 * 1024;
const SLOTS = [0, 1] as const;
const EMPTY_CUES: readonly SubtitleCue[] = [];
/** Widgets that use Space or the arrow keys themselves. */
const OWN_KEYS_SELECTOR =
  "button, a[href], [role=button], [role=tab], [role=slider], [role=radio], [role=checkbox], [tabindex]:not([tabindex='-1'])";

function usePrefersReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const onChange = () => setReduced(media.matches);
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
}

/**
 * One of the two video elements. It holds at most one clip's Blob, fetched through the
 * authenticated asset path with `gcTime: 0`: when the clip leaves the window the key changes, the
 * Blob is dropped from the cache and its object URL is revoked.
 */
function useSlotMedia(assetId: string | null) {
  const query = useAssetMedia(assetId, PLAYER_VIDEO_MAX_BYTES, {
    enabled: Boolean(assetId),
    gcTime: 0,
  });
  const url = useObjectUrl(assetId ? query.data : null);
  return { url, error: assetId ? query.error : null };
}

function safePlay(media: HTMLMediaElement) {
  const result = media.play() as Promise<void> | undefined;
  if (result && typeof result.catch === "function") result.catch(() => {});
}

interface BackgroundTrackProps {
  track: AudioTrackDraft;
  /** True once Play was pressed (and until Show frame / unmount); nothing loads before. */
  active: boolean;
  playing: boolean;
  /** Timeline seconds (title card included: tracks start at 0 like in the export). */
  time: number;
  totalSeconds: number;
  onFailed: (name: string | null) => void;
}

/**
 * One music / voice-over track of the preview. Its file is fetched through the authenticated
 * asset path only while the player is active (bounded by `AUDIO_PREVIEW_MAX_BYTES`, `gcTime: 0`),
 * so Show frame or unmounting drops the Blob and revokes its URL. The element follows the player
 * clock: it loops like `-stream_loop -1`, pauses with the player and its level follows the track
 * volume and fades (approximated; the export is the reference).
 */
function BackgroundTrack({
  track,
  active,
  playing,
  time,
  totalSeconds,
  onFailed,
}: BackgroundTrackProps) {
  const assetId = active ? track.assetId : null;
  const query = useAssetMedia(assetId, AUDIO_PREVIEW_MAX_BYTES, {
    enabled: Boolean(assetId),
    gcTime: 0,
  });
  const url = useObjectUrl(assetId ? query.data : null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const fileSeconds = useAudioDurationStore((state) =>
    track.assetId ? state.byAssetId[track.assetId] : undefined,
  );
  const setDuration = useAudioDurationStore((state) => state.set);
  const failed = Boolean(assetId && query.error);
  useEffect(() => {
    onFailed(failed ? track.name : null);
  }, [failed, track.name, onFailed]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !url) return;
    const known = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
    const target = loopPosition(time, known ?? fileSeconds ?? null);
    const level =
      clampVolume(track.volume) *
      fadeGain(time, totalSeconds, track.fadeInSeconds, track.fadeOutSeconds);
    audio.volume = elementVolume(level);
    const inRange = time < totalSeconds;
    const tolerance = playing ? 0.3 : 0.05;
    if (Math.abs(audio.currentTime - target) > tolerance) audio.currentTime = target;
    if (playing && inRange) {
      if (audio.paused) safePlay(audio);
    } else if (!audio.paused) {
      audio.pause();
    }
  });

  if (!url) return null;
  return (
    <audio
      ref={audioRef}
      src={url}
      loop
      preload="auto"
      data-testid="sequence-player-audio"
      data-asset-id={track.assetId ?? ""}
      onLoadedMetadata={(event) => {
        if (track.assetId) setDuration(track.assetId, event.currentTarget.duration);
      }}
    />
  );
}

interface SequencePlayerProps {
  clock: SequenceClock;
  clips: readonly DraftClip[];
  playhead: PlayheadStore;
  /** Title card text shown on black during the title segment. */
  titleText: string;
  /** Poster still of a clip (its first frame), used before anything is played. */
  posterFor: (clip: DraftClip) => string | null;
  /** The clip selected in the inspector, for the single-clip preview and the label. */
  selectedIndex: number;
  /** Music / voice-over tracks; unmuted ones with a file play along (muted ones stay silent). */
  audioTracks?: readonly AudioTrackDraft[];
  /**
   * Subtitle cues on the sequence timeline (already shifted by the title card, like the
   * exporter's `-itsoffset`); the cue at the playhead is drawn over the picture.
   */
  subtitleCues?: readonly SubtitleCue[];
}

/**
 * Approximate in-browser preview of the draft sequence. Nothing is downloaded until Play; then
 * only the current clip's video and, within a couple of seconds of the next clip, that clip's
 * video are held (two `<video>` elements, crossfaded by opacity at a dissolve). Gaps are black and
 * the title card is its text on black. The exporter remains the reference for the real result.
 */
export function SequencePlayer({
  clock,
  clips,
  playhead,
  titleText,
  posterFor,
  selectedIndex,
  audioTracks = [],
  subtitleCues = EMPTY_CUES,
}: SequencePlayerProps) {
  const { t } = useTranslation("timeline-editor");
  const aspect = useMediaAspect();
  const reducedMotion = usePrefersReducedMotion();
  const time = usePlayhead(playhead);
  const [active, setActive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [solo, setSolo] = useState<number | null>(null);
  const [failedTracks, setFailedTracks] = useState<Record<string, string>>({});
  const videoRefs = [useRef<HTMLVideoElement>(null), useRef<HTMLVideoElement>(null)];

  const soloRange = solo !== null ? clipRange(clock, solo) : null;
  const effectiveSolo = soloRange ? solo : null;
  const rangeEnd = soloRange ? soloRange.end : clock.totalSeconds;
  const frame = frameAt(clock, time, { solo: effectiveSolo });
  const held = active ? mediaWindow(clock, time, { solo: effectiveSolo }) : [];
  // Consecutive clips alternate between the two elements, so a dissolve always uses both.
  const slotClip = SLOTS.map((slot) => held.find((index) => index % 2 === slot) ?? null);
  const slot0 = useSlotMedia(slotClip[0] !== null ? (clips[slotClip[0]]?.assetId ?? null) : null);
  const slot1 = useSlotMedia(slotClip[1] !== null ? (clips[slotClip[1]]?.assetId ?? null) : null);
  const slots = [slot0, slot1];
  const slotOf = (clipIndex: number) => slotClip.indexOf(clipIndex);

  const visibleWithMedia = frame.layers.filter((layer) => clips[layer.clipIndex]?.assetId);
  const failed = visibleWithMedia.find((layer) => slots[slotOf(layer.clipIndex)]?.error);
  const failedError = failed ? slots[slotOf(failed.clipIndex)]?.error : null;
  const buffering =
    active &&
    !failed &&
    visibleWithMedia.some((layer) => {
      const slot = slotOf(layer.clipIndex);
      return slot < 0 || !slots[slot]?.url;
    });
  const missingMedia = active
    ? frame.layers.find((layer) => !clips[layer.clipIndex]?.assetId)
    : undefined;

  // A failed clip stops playback; the message stays until the playhead moves on.
  const hasFailure = Boolean(failed);
  useEffect(() => {
    if (hasFailure) setPlaying(false);
  }, [hasFailure]);

  // Leaving the single-clip range (scrubbing elsewhere) returns to the whole sequence.
  useEffect(() => {
    if (!soloRange) return;
    const frameSeconds = 1 / clock.fps;
    if (time < soloRange.start - frameSeconds || time > soloRange.end + frameSeconds) {
      setSolo(null);
    }
  }, [time, soloRange, clock.fps]);

  // The clock: advance the playhead with wall time while playing and not waiting for media.
  const bufferingRef = useRef(buffering);
  bufferingRef.current = buffering;
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frameId = 0;
    const tick = () => {
      const now = performance.now();
      const elapsed = Math.max(0, (now - last) / 1000);
      last = now;
      if (!bufferingRef.current) {
        const next = Math.min(rangeEnd, playhead.get() + elapsed);
        playhead.set(next);
        if (next >= rangeEnd) {
          setPlaying(false);
          return;
        }
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [playing, rangeEnd, playhead]);

  // Keep both video elements on the clock: seek when they drift, play only what is visible.
  useEffect(() => {
    SLOTS.forEach((slot) => {
      const video = videoRefs[slot].current;
      const clipIndex = slotClip[slot];
      if (!video || clipIndex === null || !slots[slot]?.url) return;
      const layer = frame.layers.find((candidate) => candidate.clipIndex === clipIndex);
      const segment = clock.clipSegments[clipIndex];
      const target = layer ? layer.mediaTime : (segment?.trimStart ?? 0);
      const tolerance = playing && layer ? 0.25 : 0.01;
      if (Math.abs(video.currentTime - target) > tolerance) video.currentTime = target;
      // Clip sound: only sources measured to have audio are unmuted; level follows the clip
      // volume, its fades and the dissolve opacity (approximation of the exporter's mix).
      const clip = clips[clipIndex];
      const audible = clip?.sourceHasAudio === true && Boolean(layer);
      video.muted = !audible;
      if (audible && clip && layer && segment) {
        const duration = Math.max(0.1, segment.end - segment.start);
        const offset = layer.mediaTime - segment.trimStart;
        const gain =
          clampVolume(clip.volume) *
          fadeGain(offset, duration, clip.fadeInSeconds, clip.fadeOutSeconds) *
          layer.opacity;
        video.volume = elementVolume(gain);
      }
      if (playing && layer && !buffering) {
        if (video.paused) safePlay(video);
      } else if (!video.paused) {
        video.pause();
      }
    });
  });

  const togglePlay = useCallback(() => {
    if (playing) {
      setPlaying(false);
      return;
    }
    setSolo(null);
    setActive(true);
    const frameSeconds = 1 / clock.fps;
    if (playhead.get() >= clock.totalSeconds - frameSeconds) playhead.set(0);
    setPlaying(clock.totalSeconds > 0);
  }, [playing, clock, playhead]);

  const playSelectedClip = () => {
    const range = clipRange(clock, selectedIndex);
    if (!range) return;
    setSolo(selectedIndex);
    playhead.set(range.start);
    setActive(true);
    setPlaying(true);
  };

  const step = useCallback(
    (delta: number) => {
      setPlaying(false);
      playhead.set(stepFrame(clock, playhead.get(), delta));
    },
    [clock, playhead],
  );

  const onTrackFailed = useCallback((key: string, name: string | null) => {
    setFailedTracks((current) => {
      if (name === null) {
        if (!(key in current)) return current;
        const next = { ...current };
        delete next[key];
        return next;
      }
      return current[key] === name ? current : { ...current, [key]: name };
    });
  }, []);
  const playedTracks = audibleTracks(audioTracks);
  const trackFailure = Object.values(failedTracks)[0];

  const showFrame = () => {
    setPlaying(false);
    setSolo(null);
    setActive(false);
  };

  // Space plays/pauses and ←/→ step one frame, unless the key belongs to something else.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (hasCommandModifier(event) || event.shiftKey || isImeComposing(event)) return;
      const target = event.target;
      if (isEditableTarget(target) || isInsideOverlay(target) || isMediaTarget(target)) return;
      if (target instanceof Element && target.closest(OWN_KEYS_SELECTOR)) return;
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
      if (event.key === " " || event.code === "Space") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, step]);

  const topLayer = frame.layers[frame.layers.length - 1];
  const posterClip = topLayer ? clips[topLayer.clipIndex] : undefined;
  const selectedClip = clips[selectedIndex];
  const errorText =
    failed && failedError
      ? failedError instanceof ApiError && failedError.category === "too_large"
        ? t("player.tooLarge", {
            n: failed.clipIndex + 1,
            mb: formatNumber(PLAYER_VIDEO_MAX_BYTES / (1024 * 1024)),
          })
        : t("player.loadFailed", { n: failed.clipIndex + 1 })
      : missingMedia
        ? t("player.noMedia", { n: missingMedia.clipIndex + 1 })
        : null;
  const layerStyle = (slot: number): CSSProperties => {
    const clipIndex = slotClip[slot];
    const position = frame.layers.findIndex((layer) => layer.clipIndex === clipIndex);
    const layer = position >= 0 ? frame.layers[position] : undefined;
    const opacity = !layer ? 0 : reducedMotion ? (layer.opacity >= 0.5 ? 1 : 0) : layer.opacity;
    return { opacity, zIndex: position >= 0 ? position + 1 : 0 };
  };
  const shownTime = clampTime(clock, time);
  const onScreenCues = cuesAt(subtitleCues, shownTime);

  return (
    <section
      aria-label={t("player.region")}
      className="flex min-h-0 flex-col items-center justify-center gap-3"
      data-testid="clip-viewer"
    >
      {/* The stage fits the largest frame of the project's ratio into this box (1:1, 9:16, 21:9
          included); below lg the box has its own height because the section is content-sized. */}
      <AspectStage ratio={aspect.ratio} className="h-[min(52dvh,26rem)] w-full lg:h-auto lg:flex-1">
        <div
          className="relative size-full overflow-hidden rounded-xl border border-white/10 bg-media-well"
          data-testid="sequence-player-stage"
          data-kind={frame.kind}
          data-active={active ? "true" : "false"}
        >
          {active ? (
            SLOTS.map((slot) => (
              <video
                key={slot}
                ref={videoRefs[slot]}
                src={slots[slot]?.url ?? undefined}
                muted={clips[slotClip[slot] ?? -1]?.sourceHasAudio !== true}
                playsInline
                preload="auto"
                aria-hidden="true"
                tabIndex={-1}
                data-testid="sequence-player-video"
                data-clip-index={slotClip[slot] ?? ""}
                className="absolute inset-0 size-full object-contain"
                style={layerStyle(slot)}
              />
            ))
          ) : frame.kind === "clip" && posterClip ? (
            <TakeMedia
              assetId={posterFor(posterClip)}
              label={t("trackClip.frame", { n: (topLayer?.clipIndex ?? 0) + 1 })}
              maxBytes={FRAME_MAX_BYTES}
              variant="hero"
              fill
              still
              emptyText={t("viewer.noFrame")}
            />
          ) : null}
          {frame.kind === "title" && titleText.trim() && (
            <p
              data-testid="sequence-player-title"
              className="absolute inset-0 z-10 flex items-center justify-center p-6 text-center text-lg font-semibold whitespace-pre-line text-white"
            >
              {titleText}
            </p>
          )}
          {onScreenCues.length > 0 && (
            <p
              data-testid="sequence-player-subtitle"
              className="pointer-events-none absolute inset-x-0 bottom-[6%] z-20 flex justify-center px-4"
            >
              <span className="max-w-[90%] rounded bg-black/75 px-2 py-0.5 text-center text-sm whitespace-pre-line text-white">
                {onScreenCues.map((cue) => cue.text).join("\n")}
              </span>
            </p>
          )}
          {frame.kind === "black" && clips.length > 0 && (
            <span className="absolute inset-0 flex items-center justify-center text-xs text-white/40">
              {t("player.gap")}
            </span>
          )}
          {buffering && (
            <p
              role="status"
              className="absolute inset-x-0 bottom-3 z-20 flex items-center justify-center gap-2 text-xs text-white"
            >
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              {t("player.loading")}
            </p>
          )}
          {playedTracks.map((track) => (
            <BackgroundTrack
              key={track.key}
              track={track}
              active={active}
              playing={playing && !buffering && !failed}
              time={time}
              totalSeconds={clock.totalSeconds}
              onFailed={(name) => onTrackFailed(track.key, name)}
            />
          ))}
          {active && trackFailure && !errorText && (
            <p
              role="alert"
              className="absolute inset-x-3 bottom-3 z-20 rounded-md bg-black/70 px-2 py-1 text-center text-xs text-white"
            >
              {t("player.audioFailed", { name: trackFailure })}
            </p>
          )}
          {errorText && (
            <p
              role="alert"
              className="absolute inset-x-3 bottom-3 z-20 rounded-md bg-black/70 px-2 py-1 text-center text-xs text-white"
            >
              {errorText}
            </p>
          )}
          <span className="pointer-events-none absolute top-3 left-3 z-20 rounded-md bg-black/55 px-2 py-1 font-mono text-xs text-white backdrop-blur">
            {effectiveSolo !== null
              ? t("player.soloing", { n: effectiveSolo + 1 })
              : t("player.approx")}
          </span>
        </div>
      </AspectStage>

      <div className="flex w-full flex-wrap items-center justify-center gap-2">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={t("player.stepBack")}
          onClick={() => step(-1)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="sm"
          className="rounded-full"
          data-testid="player-play"
          disabled={clock.totalSeconds <= 0}
          onClick={togglePlay}
        >
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          {playing ? t("player.pause") : t("player.play")}
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={t("player.stepForward")}
          onClick={() => step(1)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
        <span
          data-testid="player-timecode"
          className="min-w-[13rem] text-center font-mono text-xs text-foreground tabular-nums"
        >
          {t("player.timecode", {
            time: formatTimecode(shownTime, clock.fps),
            total: formatTimecode(clock.totalSeconds, clock.fps),
          })}
        </span>
        {selectedClip?.assetId && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="rounded-full"
            onClick={playSelectedClip}
          >
            <Film aria-hidden="true" />
            {t("player.playClip")}
          </Button>
        )}
        {active && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="rounded-full"
            onClick={showFrame}
          >
            <ImageIcon aria-hidden="true" />
            {t("player.stop")}
          </Button>
        )}
      </div>
      <p className="text-center text-xs text-muted-foreground">
        {active
          ? t("player.shortcuts")
          : t("player.loadHint", {
              mb: formatNumber(PLAYER_VIDEO_MAX_BYTES / (1024 * 1024)),
            })}
      </p>
    </section>
  );
}
