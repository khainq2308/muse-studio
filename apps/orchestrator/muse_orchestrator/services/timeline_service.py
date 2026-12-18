from __future__ import annotations

import hashlib
import inspect
import json
import logging
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from muse_orchestrator.core.config import settings
from muse_orchestrator.services.post_camera_move import from_snapshot, scale_filter

ASPECT_RESOLUTION_MAP: dict[str, str] = {
    "16:9": "1920x1080",
    "9:16": "1080x1920",
    "1:1": "1080x1080",
    "21:9": "2560x1080",
}

_SAFE_RES_RE = re.compile(r"^\d{2,4}x\d{2,4}$")

_FONT_PATH = os.path.join(
    os.path.dirname(os.path.dirname(__file__)), "assets", "fonts", "NotoSans-Bold.ttf"
)

MAX_TITLE_CARD_TEXT_CHARS = 2000


@dataclass(frozen=True)
class TitleCardConfig:
    duration_seconds: float
    text: str


def normalize_title_card(value: Any) -> TitleCardConfig:
    """Validate title metadata consistently across API, planner and renderer.

    Legacy title metadata without a duration remains valid but inactive.
    A positive duration requires non-empty title text.
    """
    if value is None:
        return TitleCardConfig(duration_seconds=0.0, text="")
    if not isinstance(value, dict):
        raise ValueError("title_card must be an object.")

    raw_duration = value.get("duration_seconds", 0.0)
    if isinstance(raw_duration, bool):
        raise ValueError("title_card.duration_seconds must be a finite number between 0 and 60 seconds.")
    try:
        duration = float(raw_duration)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("title_card.duration_seconds must be a finite number between 0 and 60 seconds.") from exc
    if not math.isfinite(duration) or duration < 0 or duration > 60:
        raise ValueError("title_card.duration_seconds must be between 0 and 60.")

    text_candidates: list[str] = []
    for key in ("title", "text"):
        raw_text = value.get(key)
        if raw_text is None:
            continue
        if not isinstance(raw_text, str):
            raise ValueError(f"title_card.{key} must be a string.")
        if len(raw_text) > MAX_TITLE_CARD_TEXT_CHARS:
            raise ValueError(
                f"title_card.{key} must be at most {MAX_TITLE_CARD_TEXT_CHARS} characters."
            )
        text_candidates.append(raw_text.strip())

    text = next((candidate for candidate in text_candidates if candidate), "")
    if duration > 0 and not text:
        raise ValueError("title_card.title or title_card.text is required when duration_seconds is positive.")

    normalized_duration = round(duration, 3)
    if duration > 0 and normalized_duration == 0:
        raise ValueError("title_card.duration_seconds must be 0 or at least 0.001 seconds.")

    return TitleCardConfig(duration_seconds=normalized_duration, text=text)

# Thresholds shared with analyze_clips_and_detect_anomalies.
_GAP_TOLERANCE_SECONDS = 0.05
_MIN_TRANSITION_MARGIN_SECONDS = 0.05
# ARCH-005: limits come from Settings (env EXPORT_FFMPEG_TIMEOUT_SECONDS,
# EXPORT_FFPROBE_TIMEOUT_SECONDS, EXPORT_MAX_DURATION_SECONDS, EXPORT_MAX_CLIPS).
_FFMPEG_TIMEOUT_SECONDS = float(settings.export_ffmpeg_timeout_seconds)
_FFPROBE_TIMEOUT_SECONDS = float(settings.export_ffprobe_timeout_seconds)
_STDERR_TAIL_CHARS = 800
# Hard caps for one export render; restored or tampered timelines must not be able
# to request an unbounded encode (e.g. a 10^7 s black gap).
MAX_EXPORT_DURATION_SECONDS = float(settings.export_max_duration_seconds)
MAX_EXPORT_CLIPS = int(settings.export_max_clips)
# A verified output may differ from the plan by max(0.5 s, 1 %): enough for codec
# frame rounding, small enough to catch a dropped or duplicated clip.
_VERIFY_MIN_TOLERANCE_SECONDS = 0.5
_VERIFY_RELATIVE_TOLERANCE = 0.01
# --- export audio -----------------------------------------------------------------------------
# Same ceiling as the timeline API (MAX_TIMELINE_AUDIO_TRACKS); restored rows are re-checked here.
MAX_EXPORT_AUDIO_TRACKS = 32
_AUDIO_SAMPLE_RATE = 44100
# Every audio segment is normalised to one format so concat/acrossfade/amix never see a mix.
_AUDIO_FORMAT = f"aformat=sample_fmts=fltp:sample_rates={_AUDIO_SAMPLE_RATE}:channel_layouts=stereo"
# Same ceiling as the API (volume le=2.0); larger restored values are clamped, not trusted.
_MAX_AUDIO_VOLUME = 2.0
# Peak ceiling of the final mix (linear, about -0.45 dBFS): summed tracks never clip in AAC.
_LIMITER_CEILING = 0.95
# Loudness of an exported film with sound: the web/video norm.
_TARGET_LUFS = -16.0
_TARGET_TP = -1.5
_TARGET_LRA = 11.0
# Below this the film is treated as silent and its level is left alone.
_SILENT_LUFS = -60.0
_LOUDNESS_TIMEOUT_SECONDS = 300.0
# Fade of the whole film's sound at its start and end (seconds).
_FILM_FADE_IN = 0.3
_FILM_FADE_OUT = 0.6
# Edge fade of each clip's sound at a hard cut (seconds).
_EDGE_FADE = 0.02

# An export that should carry sound but peaks at or below this is silent: digital silence
# measures -91 dB, quiet but real program audio stays far above -60 dB.
_AUDIBLE_MIN_MAX_VOLUME_DB = -60.0
_MAX_VOLUME_RE = re.compile(r"max_volume:\s*(-?(?:\d+(?:\.\d+)?|inf)) dB")
logger = logging.getLogger(__name__)
_CANCEL_POLL_SECONDS = 0.25
_TERMINATE_GRACE_SECONDS = 5.0
# ARCH-005: total wall-clock budget build_export_plan may spend probing source clips.
# One ARQ export job covers source probing + the FFmpeg render + output verification
# (two FFprobe calls). Settings guarantees job timeout > render + verification; half of
# the remaining slack goes to source probing, the other half stays as headroom for
# DB/filesystem work, so per-clip probing can never push the job past its ARQ timeout.
_EXPORT_PROBE_BUDGET_SECONDS = max(
    0.0,
    (
        float(settings.export_job_timeout_seconds)
        - _FFMPEG_TIMEOUT_SECONDS
        - float(settings.export_verify_budget_seconds)
    )
    / 2.0,
)


def _finite(value: Any, label: str, position: int) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ExportError(f"Clip #{position}: {label} is not a number.") from exc
    if not math.isfinite(number):
        raise ExportError(f"Clip #{position}: {label} must be a finite number.")
    return number


def _clamp_volume(value: float) -> float:
    return min(_MAX_AUDIO_VOLUME, max(0.0, float(value)))


def _afade_filters(duration: float, fade_in: float, fade_out: float) -> list[str]:
    """afade filters for one segment; fades are clamped to the segment, zero-length ones omitted."""
    parts: list[str] = []
    fade_in = round(min(max(0.0, float(fade_in)), duration), 3)
    fade_out = round(min(max(0.0, float(fade_out)), duration), 3)
    if fade_in > 0:
        parts.append(f"afade=t=in:st=0:d={fade_in:.3f}")
    if fade_out > 0:
        parts.append(f"afade=t=out:st={max(0.0, duration - fade_out):.3f}:d={fade_out:.3f}")
    return parts


class ExportError(Exception):
    """An export could not produce a verified MP4. Never raised for a "valid" fake output."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int = 422,
        ffmpeg_args: list[str] | None = None,
        probe_meta: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.ffmpeg_args = ffmpeg_args or []
        self.probe_meta = probe_meta or {}


def _stop_child(child: subprocess.Popen[bytes]) -> None:
    """Stop and reap a still-running FFmpeg child with a bounded wait.

    SIGTERM first so FFmpeg can close its muxer, then SIGKILL; every wait is bounded so a
    wedged child can never hang the render thread (and with it the worker's cancel path).
    """
    if child.poll() is not None:
        return
    child.terminate()
    try:
        child.wait(timeout=_TERMINATE_GRACE_SECONDS)
        return
    except subprocess.TimeoutExpired:
        pass
    child.kill()
    try:
        child.wait(timeout=_TERMINATE_GRACE_SECONDS)
    except subprocess.TimeoutExpired:
        logger.error("FFmpeg child %s did not exit after SIGKILL; leaving it to the OS", child.pid)


class ExportCanceledError(ExportError):
    """The render was cancelled by the caller; the child FFmpeg was killed and output removed."""

    def __init__(self, message: str = "Export was cancelled.", **kwargs: Any) -> None:
        kwargs.setdefault("status_code", 409)
        super().__init__(message, **kwargs)


@dataclass
class ExportClip:
    """A video clip resolved to a real file on disk, ready to be placed on the timeline."""

    path: str
    effective_duration: float
    trim_start: float = 0.0
    transition_type: str = "hard_cut"
    transition_duration: float = 0.0
    start_time: float | None = None
    # Clip audio controls (TimelineClipRecord); defaults keep pre-audio job snapshots loadable.
    volume: float = 1.0
    fade_in: float = 0.0
    fade_out: float = 0.0
    # Push-in ("in") or pull-out ("out") made at export (services/post_camera_move.py); "" for none.
    post_move_direction: str = ""
    post_move_scale: float = 1.0


@dataclass
class ExportAudioTrack:
    """A music / voice-over track resolved to an audio file inside MEDIA_ROOT.

    It starts at 0 s of the export (title card included), loops until the timeline ends and is
    trimmed there. Names and other text never enter the filter graph.
    """

    path: str
    volume: float = 1.0
    fade_in: float = 0.0
    fade_out: float = 0.0


@dataclass
class ExportPlan:
    args: list[str]
    expected_duration: float
    width: int
    height: int
    fps: int
    has_subtitles: bool = False
    has_title_card: bool = False
    notes: list[str] = field(default_factory=list)
    # True when an unmuted music/voice track with volume > 0 is mixed (clip audio alone may be
    # digitally silent and never sets it); verification then requires the output to measure
    # louder than _AUDIBLE_MIN_MAX_VOLUME_DB.
    expects_audible_audio: bool = False
    # Per input clip: did FFprobe find an audio stream that is mixed into the bed?
    clip_has_audio: list[bool] = field(default_factory=list)


class TimelineValidationService:
    """
    Tính toán vị trí thời gian của các Clip trên Timeline, phát hiện Gap/Overlap,
    cảnh báo các Shot thiếu Selected Take, và dựng + chạy lệnh FFmpeg an toàn (argv, không dùng shell).
    """

    @staticmethod
    def resolve_resolution(aspect_ratio: str, custom_res: str | None = None) -> str:
        if custom_res and _SAFE_RES_RE.match(custom_res):
            width, height = (int(part) for part in custom_res.split("x"))
            # libx264/yuv420p requires even dimensions; also bound the encode size.
            if all(dim % 2 == 0 and 16 <= dim <= 4096 for dim in (width, height)):
                return custom_res
        return ASPECT_RESOLUTION_MAP.get(aspect_ratio, "1920x1080")

    @staticmethod
    def analyze_clips_and_detect_anomalies(
        clips: list[dict[str, Any]],
        missing_shot_ids: list[str],
    ) -> tuple[float, list[dict[str, Any]]]:
        warnings: list[dict[str, Any]] = []
        for m_id in missing_shot_ids:
            warnings.append({
                "code": "MISSING_SELECTED_TAKE",
                "severity": "warning",
                "message": f"Shot '{m_id}' chưa có Selected Take hợp lệ để đưa vào Timeline.",
                "shot_id": m_id,
            })

        total_duration = 0.0
        prev_end: float | None = None

        for idx, c in enumerate(clips):
            src_dur = float(c.get("source_duration_seconds", 5.0))
            trim_s = max(0.0, float(c.get("trim_start_seconds", 0.0)))
            trim_e = max(0.0, float(c.get("trim_end_seconds", 0.0)))
            eff_dur = max(0.1, round(src_dur - trim_s - trim_e, 3))
            c["effective_duration_seconds"] = eff_dur

            start_t = c.get("start_time_seconds")
            if start_t is None:
                # Tự động xếp nối tiếp; nếu là cross_dissolve thì lùi nhẹ theo transition_duration
                trans_dur = float(c.get("transition_duration_seconds", 0.0)) if c.get("transition_type") == "cross_dissolve" else 0.0
                start_t = max(0.0, round(total_duration - trans_dur, 3)) if idx > 0 else 0.0
                c["start_time_seconds"] = start_t
            else:
                start_t = float(start_t)

            if prev_end is not None:
                delta = round(start_t - prev_end, 3)
                if delta > _GAP_TOLERANCE_SECONDS:
                    warnings.append({
                        "code": "TIMELINE_GAP",
                        "severity": "warning",
                        "message": f"Phát hiện khoảng trống (gap {delta}s) trước clip #{idx + 1}.",
                        "clip_index": idx,
                    })
                elif delta < -_GAP_TOLERANCE_SECONDS and c.get("transition_type") != "cross_dissolve":
                    warnings.append({
                        "code": "TIMELINE_OVERLAP",
                        "severity": "warning",
                        "message": f"Phát hiện chồng lấp ({abs(delta)}s) tại clip #{idx + 1} khi đang dùng hard_cut.",
                        "clip_index": idx,
                    })

            clip_end = round(start_t + eff_dur, 3)
            prev_end = clip_end
            if clip_end > total_duration:
                total_duration = clip_end

        return round(total_duration, 3), warnings

    @classmethod
    def build_export_plan(
        cls,
        clips: list[ExportClip],
        output_path: str,
        fps: int,
        resolution: str,
        *,
        probe_budget_seconds: float | None = None,
        title_card: dict[str, Any] | None = None,
        title_image_path: str | None = None,
        subtitle_path: str | None = None,
        audio_tracks: list[ExportAudioTrack] | None = None,
    ) -> ExportPlan:
        """
        Build an FFmpeg argv (list[str], never a shell string) that assembles the real clips:
        each clip is trimmed, scaled/padded to the output frame, then joined with a hard cut
        (concat) or cross dissolve (xfade). Gaps on the timeline are filled with black.
        A clip that starts before the previous one ends is only accepted as a cross dissolve
        whose length equals that overlap; any other overlap raises ExportError, so the rendered
        duration always matches the timeline instead of silently growing.

        Title card (if present) is rendered as the intro segment at the start of the timeline.
        Subtitles (if provided) are embedded as a mov_text subtitle track.

        Audio: an audio "bed" is built segment by segment in step with the video. A clip whose
        source has an audio stream contributes that audio (trimmed like the video, volume,
        fades, padded/cut to exactly the clip length); a clip without audio, a gap and the
        title card contribute generated silence of the same length; a cross dissolve becomes
        an ``acrossfade`` of the same duration as the ``xfade``. Each ``audio_tracks`` entry
        (music / voice-over) starts at 0 s, loops (``-stream_loop -1``), is trimmed to the
        timeline, gets its volume and fades, and is mixed with the bed by ``amix`` followed by
        an ``alimiter``. Only validated numbers are interpolated into the filter graph; paths
        stay separate argv elements.

        Source clips and audio tracks are probed with FFprobe under one overall deadline
        (``probe_budget_seconds``, default ``_EXPORT_PROBE_BUDGET_SECONDS``); each probe gets
        at most the remaining budget and ExportError(504) is raised once it is exhausted.
        """
        if not clips:
            raise ExportError("Timeline không có clip video nào có asset hợp lệ để export.")
        if len(clips) > MAX_EXPORT_CLIPS:
            raise ExportError(f"Timeline có {len(clips)} clip, vượt giới hạn export {MAX_EXPORT_CLIPS} clip.")
        audio_tracks = list(audio_tracks or [])
        if len(audio_tracks) > MAX_EXPORT_AUDIO_TRACKS:
            raise ExportError(
                f"Timeline có {len(audio_tracks)} audio track, vượt giới hạn export {MAX_EXPORT_AUDIO_TRACKS}."
            )
        # Reject NaN/Infinity before any arithmetic: restored rows bypass API validation.
        clips = [
            ExportClip(
                path=clip.path,
                effective_duration=_finite(clip.effective_duration, "effective_duration", position),
                trim_start=_finite(clip.trim_start, "trim_start", position),
                transition_type=clip.transition_type,
                transition_duration=_finite(clip.transition_duration, "transition_duration", position),
                start_time=(
                    None if clip.start_time is None else _finite(clip.start_time, "start_time", position)
                ),
                volume=_finite(clip.volume, "volume", position),
                fade_in=_finite(clip.fade_in, "fade_in", position),
                fade_out=_finite(clip.fade_out, "fade_out", position),
                post_move_direction=clip.post_move_direction,
                post_move_scale=_finite(clip.post_move_scale, "post_move_scale", position),
            )
            for position, clip in enumerate(clips, start=1)
        ]
        audio_tracks = [
            ExportAudioTrack(
                path=track.path,
                volume=_finite(track.volume, "audio track volume", position),
                fade_in=_finite(track.fade_in, "audio track fade_in", position),
                fade_out=_finite(track.fade_out, "audio track fade_out", position),
            )
            for position, track in enumerate(audio_tracks, start=1)
        ]
        max_duration = float(MAX_EXPORT_DURATION_SECONDS)
        probe_budget = _EXPORT_PROBE_BUDGET_SECONDS if probe_budget_seconds is None else float(probe_budget_seconds)
        probe_deadline: float | None = None  # started lazily at the first real probe

        def probe_timeout(position: int) -> float:
            nonlocal probe_deadline
            if probe_deadline is None:
                probe_deadline = time.monotonic() + max(0.0, probe_budget)
            remaining = probe_deadline - time.monotonic()
            if remaining <= 0:
                raise ExportError(
                    f"FFprobe source-clip probing exceeded its {probe_budget:.0f}s budget "
                    f"at clip #{position}; export aborted.",
                    status_code=504,
                )
            return min(_FFPROBE_TIMEOUT_SECONDS, remaining)

        safe_res = cls.resolve_resolution("", resolution)
        width, height = (int(v) for v in safe_res.split("x"))
        safe_fps = max(12, min(60, int(fps)))

        inputs: list[str] = []
        filters: list[str] = []
        state: dict[str, Any] = {
            "inputs": 0, "labels": 0, "acc": None, "aacc": None, "end": 0.0, "last": 0.0,
        }

        def next_label(prefix: str) -> str:
            state["labels"] += 1
            return f"{prefix}{state['labels']}"

        def add_black(duration: float) -> str:
            idx = state["inputs"]
            state["inputs"] += 1
            inputs.extend([
                "-f", "lavfi", "-t", f"{duration:.3f}",
                "-i", f"color=c=black:s={width}x{height}:r={safe_fps}",
            ])
            label = next_label("g")
            filters.append(f"[{idx}:v]setpts=PTS-STARTPTS,setsar=1,format=yuv420p[{label}]")
            return label

        def add_clip(clip: ExportClip) -> tuple[str, int]:
            idx = state["inputs"]
            state["inputs"] += 1
            # Local files only: stops a crafted container from making ffmpeg open other protocols.
            inputs.extend(["-protocol_whitelist", "file,pipe", "-i", clip.path])
            label = next_label("v")
            start = max(0.0, clip.trim_start)
            end = start + clip.effective_duration
            move = from_snapshot({"direction": clip.post_move_direction, "scale": clip.post_move_scale})
            post_move = f"{scale_filter(move, clip.effective_duration, width, height)}," if move else ""
            filters.append(
                f"[{idx}:v]trim=start={start:.3f}:end={end:.3f},setpts=PTS-STARTPTS,"
                f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
                f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,{post_move}fps={safe_fps},format=yuv420p[{label}]"
            )
            return label, idx

        def add_silence(duration: float) -> str:
            # Generated inside the graph (no extra input): exactly ``duration`` of stereo silence.
            label = next_label("s")
            filters.append(
                f"anullsrc=r={_AUDIO_SAMPLE_RATE}:cl=stereo,atrim=duration={duration:.3f},"
                f"asetpts=PTS-STARTPTS,{_AUDIO_FORMAT}[{label}]"
            )
            return label

        def add_clip_audio(idx: int, clip: ExportClip, duration: float) -> str:
            label = next_label("ca")
            start = max(0.0, clip.trim_start)
            chain = [
                f"[{idx}:a:0]atrim=start={start:.3f}:end={start + duration:.3f}",
                "asetpts=PTS-STARTPTS",
                f"aresample={_AUDIO_SAMPLE_RATE}",
                _AUDIO_FORMAT,
                f"volume={_clamp_volume(clip.volume):.4f}",
                # A hard cut between two clips' sound clicks; a 20 ms edge fade hides it without
                # touching speech (lines start 0.2 s in or later). A user fade takes its place.
                *_afade_filters(duration, clip.fade_in or _EDGE_FADE, clip.fade_out or _EDGE_FADE),
                # Pad a short source with silence and cut a long one: the audio segment is
                # exactly as long as the video segment, so later segments stay in sync.
                "apad",
                f"atrim=end={duration:.3f}",
            ]
            filters.append(",".join(chain) + f"[{label}]")
            return label

        def append_segment(label: str, audio_label: str, duration: float, dissolve: float) -> None:
            if state["end"] + duration - dissolve > max_duration:
                raise ExportError(
                    f"Timeline dài hơn giới hạn export {max_duration:.0f}s; hãy rút ngắn timeline."
                )
            if state["acc"] is None:
                state["acc"], state["aacc"] = label, audio_label
                state["end"], state["last"] = duration, duration
                return
            out = next_label("c")
            audio_out = next_label("ac")
            if dissolve > 0:
                offset = round(state["end"] - dissolve, 3)
                filters.append(
                    f"[{state['acc']}][{label}]xfade=transition=fade:"
                    f"duration={dissolve:.3f}:offset={offset:.3f}[{out}]"
                )
                # Same overlap as the xfade, so audio and video both shrink by ``dissolve``.
                filters.append(
                    f"[{state['aacc']}][{audio_label}]acrossfade=d={dissolve:.3f}:c1=tri:c2=tri[{audio_out}]"
                )
                state["end"] = round(state["end"] + duration - dissolve, 3)
            else:
                # concat emits a 1/1000000 timebase and no frame rate; xfade needs both inputs on
                # the same timebase and a constant frame rate (newer FFmpeg rejects a 1/0 rate),
                # so pin both back to the output frame rate. Every segment is already fps-normalised,
                # so the fps filter only declares the rate and does not drop or duplicate frames.
                filters.append(
                    f"[{state['acc']}][{label}]concat=n=2:v=1:a=0,"
                    f"fps={safe_fps},settb=1/{safe_fps}[{out}]"
                )
                filters.append(f"[{state['aacc']}][{audio_label}]concat=n=2:v=0:a=1[{audio_out}]")
                state["end"] = round(state["end"] + duration, 3)
            state["acc"], state["aacc"], state["last"] = out, audio_out, duration

        notes: list[str] = []
        clip_has_audio: list[bool] = []
        expects_audible = False

        try:
            title_config = normalize_title_card(title_card)
        except ValueError as exc:
            raise ExportError(str(exc)) from exc
        title_dur = title_config.duration_seconds
        has_title_card = False

        if title_dur > 0:
            if not title_image_path or not os.path.isfile(title_image_path):
                raise ExportError(
                    "Title card has a positive duration but no rendered title image; refusing to export a blank intro."
                )
            idx = state["inputs"]
            state["inputs"] += 1
            inputs.extend([
                "-protocol_whitelist", "file,pipe",
                "-loop", "1", "-t", f"{title_dur:.3f}",
                "-i", title_image_path,
            ])
            label = next_label("tc")
            filters.append(
                f"[{idx}:v]setpts=PTS-STARTPTS,scale={width}:{height}:force_original_aspect_ratio=decrease,"
                f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={safe_fps},format=yuv420p[{label}]"
            )
            append_segment(label, add_silence(title_dur), title_dur, 0.0)
            has_title_card = True
            notes.append("title_card_rendered")

        for position, clip in enumerate(clips, start=1):
            duration = max(0.1, round(float(clip.effective_duration), 3))
            if duration > max_duration or abs(clip.trim_start) > max_duration:
                raise ExportError(f"Clip #{position} dài hơn giới hạn export {max_duration:.0f}s.")
            source_has_audio = False
            if clip.path and os.path.isfile(clip.path) and shutil.which("ffprobe"):
                req_span = round(max(0.0, float(clip.trim_start)) + duration, 3)
                # One probe per source: video duration and whether an audio stream exists.
                ok_probe, actual_v_dur, source_has_audio = cls._probe_source_streams(
                    clip.path, timeout=probe_timeout(position)
                )
                if not ok_probe:
                    # A probe cut short by the overall budget must not be read as "duration
                    # unknown, carry on": fail the export instead of skipping the check.
                    probe_timeout(position)
                    notes.append("clip_audio_probe_failed")
                if ok_probe and actual_v_dur is not None and (actual_v_dur + 0.15) < req_span:
                    raise ExportError(
                        f"Source video stream for clip #{position} is shorter ({actual_v_dur:.2f}s) "
                        f"than required clip duration ({req_span:.2f}s)."
                    )
            # Clip audio never sets expects_audible: a source's audio stream may legitimately be
            # digitally silent (quiet take, muted camera track), so silence there is not an error.
            clip_has_audio.append(source_has_audio)
            wants_dissolve = clip.transition_type == "cross_dissolve" and state["acc"] is not None
            requested = max(0.0, float(clip.transition_duration)) if wants_dissolve else 0.0
            dissolve = requested

            clip_start_time = (float(clip.start_time) + title_dur) if clip.start_time is not None else None
            if clip_start_time is not None:
                # Where the clip must start relative to what has been laid out so far:
                # > 0 is a real gap on the timeline, < 0 is an overlap with the previous clip.
                # The transition is not part of the gap; it only exists where clips overlap.
                lead = round(clip_start_time - state["end"], 3)
                if state["end"] + lead > max_duration:
                    raise ExportError(
                        f"Clip #{position} bắt đầu sau giới hạn export {max_duration:.0f}s."
                    )
                if lead > _GAP_TOLERANCE_SECONDS:
                    append_segment(add_black(lead), add_silence(lead), lead, 0.0)
                    dissolve = 0.0
                    if requested > 0:
                        notes.append("cross_dissolve_dropped_across_gap")
                elif lead < -_GAP_TOLERANCE_SECONDS:
                    if state["acc"] is None:
                        raise ExportError(
                            f"Clip #{position} có start_time âm ({float(clip.start_time):.3f}s); "
                            "timeline phải bắt đầu từ 0s trở đi."
                        )
                    overlap = -lead
                    # The only overlap that FFmpeg can render faithfully here is a cross dissolve
                    # whose length equals the overlap. Anything else would silently change the
                    # timeline's duration, so it is refused instead of being exported wrongly.
                    if not wants_dissolve or abs(overlap - requested) > _GAP_TOLERANCE_SECONDS:
                        raise ExportError(
                            f"Clip #{position} chồng lấp {overlap:.3f}s lên clip trước nhưng "
                            + (
                                f"transition cross_dissolve chỉ dài {requested:.3f}s."
                                if wants_dissolve
                                else "không dùng cross_dissolve; export không hỗ trợ chồng lấp kiểu này."
                            )
                            + " Hãy chỉnh start_time hoặc transition cho khớp.",
                        )
                else:
                    # Clips touch without overlapping, so there is nothing to dissolve across.
                    dissolve = 0.0
                    if requested > 0:
                        notes.append("cross_dissolve_ignored_without_overlap")

            if dissolve > 0:
                # A dissolve cannot be longer than either neighbouring segment.
                limit = min(state["last"], duration) - _MIN_TRANSITION_MARGIN_SECONDS
                if dissolve > limit:
                    dissolve = max(0.0, round(limit, 3))
                    notes.append("cross_dissolve_clamped_to_clip_length")

            video_label, clip_input = add_clip(ExportClip(
                path=clip.path,
                effective_duration=duration,
                trim_start=clip.trim_start,
                post_move_direction=clip.post_move_direction,
                post_move_scale=clip.post_move_scale,
            ))
            audio_label = (
                add_clip_audio(clip_input, clip, duration) if source_has_audio else add_silence(duration)
            )
            append_segment(video_label, audio_label, duration, dissolve)
        if any(clip_has_audio):
            notes.append("clip_audio_mixed")

        has_subtitles = False
        sub_idx: int | None = None
        if subtitle_path and os.path.isfile(subtitle_path):
            sub_idx = state["inputs"]
            state["inputs"] += 1
            if title_dur > 0:
                inputs.extend(["-itsoffset", f"{title_dur:.3f}"])
            inputs.extend(["-protocol_whitelist", "file,pipe", "-i", subtitle_path])
            has_subtitles = True
            notes.append("subtitles_embedded")

        expected = round(float(state["end"]), 3)
        if expected > max_duration:
            raise ExportError(f"Timeline dài hơn giới hạn export {max_duration:.0f}s.")

        music_labels: list[str] = []
        for position, track in enumerate(audio_tracks, start=1):
            if track.path and os.path.isfile(track.path) and shutil.which("ffprobe"):
                ok_probe, _video_duration, track_has_audio = cls._probe_source_streams(
                    track.path, timeout=probe_timeout(len(clips) + position)
                )
                if not ok_probe:
                    probe_timeout(len(clips) + position)
                elif not track_has_audio:
                    raise ExportError(
                        f"Audio track #{position} has no audio stream; choose another audio asset."
                    )
            idx = state["inputs"]
            state["inputs"] += 1
            # Loop the file forever; atrim cuts it at the timeline end, so a short track
            # repeats and a long one is trimmed.
            inputs.extend(["-stream_loop", "-1", "-protocol_whitelist", "file,pipe", "-i", track.path])
            label = next_label("m")
            chain = [
                f"[{idx}:a:0]atrim=end={expected:.3f}",
                "asetpts=PTS-STARTPTS",
                f"aresample={_AUDIO_SAMPLE_RATE}",
                _AUDIO_FORMAT,
                f"volume={_clamp_volume(track.volume):.4f}",
                *_afade_filters(expected, track.fade_in, track.fade_out),
            ]
            filters.append(",".join(chain) + f"[{label}]")
            music_labels.append(label)
            if _clamp_volume(track.volume) > 0:
                expects_audible = True
        if music_labels:
            notes.append("audio_tracks_mixed")

        bed = state["aacc"]
        limiter = f"alimiter=limit={_LIMITER_CEILING}:level=0:latency=1"
        if expected > 2 * (_FILM_FADE_IN + _FILM_FADE_OUT):
            # The film's sound starts and ends softly instead of being cut off (review 2026-12-18).
            limiter = (f"afade=t=in:st=0:d={_FILM_FADE_IN},"
                       f"afade=t=out:st={expected - _FILM_FADE_OUT:.3f}:d={_FILM_FADE_OUT},{limiter}")
        if music_labels:
            # normalize=0: plain sum, so a track's volume means what the user set; the limiter
            # catches the peaks that summing can produce. The bed is first and exactly as long
            # as the timeline, so duration=first ends the mix with the video.
            sources = "".join(f"[{label}]" for label in [bed, *music_labels])
            filters.append(
                f"{sources}amix=inputs={1 + len(music_labels)}:duration=first:"
                f"dropout_transition=0:normalize=0,{limiter}[aout]"
            )
        else:
            filters.append(f"[{bed}]{limiter}[aout]")

        args = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
            *inputs,
            "-filter_complex", ";".join(filters),
            "-map", f"[{state['acc']}]",
            "-map", "[aout]",
        ]
        if sub_idx is not None:
            args.extend(["-map", f"{sub_idx}:s", "-c:s", "mov_text"])
        args.extend([
            "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            "-t", f"{expected:.3f}",
            output_path,
        ])
        return ExportPlan(
            args=args,
            expected_duration=expected,
            width=width,
            height=height,
            fps=safe_fps,
            has_subtitles=has_subtitles,
            has_title_card=has_title_card,
            notes=notes,
            expects_audible_audio=expects_audible,
            clip_has_audio=clip_has_audio,
        )

    @staticmethod
    def _accepts_kwarg(function: Any, name: str) -> bool:
        try:
            parameters = inspect.signature(function).parameters
        except (TypeError, ValueError):
            return True
        return name in parameters or any(
            parameter.kind == inspect.Parameter.VAR_KEYWORD for parameter in parameters.values()
        )

    @staticmethod
    def _stderr_tail(text: str) -> str:
        return (text or "").strip()[-_STDERR_TAIL_CHARS:]

    @staticmethod
    def _parse_fps(rate_str: Any, fallback: float = 24.0) -> float:
        if not rate_str or rate_str in ("0/0", "N/A"):
            return float(fallback)
        s = str(rate_str)
        if "/" in s:
            n_s, d_s = s.split("/", 1)
            try:
                n, d = float(n_s), float(d_s)
                if n > 0 and d > 0:
                    return n / d
            except ValueError:
                return float(fallback)
        try:
            v = float(s)
            return v if v > 0 else float(fallback)
        except ValueError:
            return float(fallback)

    @classmethod
    def _probe_video_stream_duration(
        cls, file_path: str, fallback_fps: float = 24.0, *, timeout: float | None = None
    ) -> tuple[bool, float | None]:
        if not shutil.which("ffprobe") or not os.path.isfile(file_path):
            return False, None
        cmd = [
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=codec_type,duration,nb_frames,avg_frame_rate,r_frame_rate",
            "-of", "json", str(file_path),
        ]
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                check=False,
                timeout=_FFPROBE_TIMEOUT_SECONDS if timeout is None else timeout,
            )
        except (OSError, subprocess.TimeoutExpired):
            return False, None
        if proc.returncode != 0:
            return False, None
        try:
            data = json.loads(proc.stdout or "{}")
        except json.JSONDecodeError:
            return False, None
        streams = data.get("streams") or []
        if not streams:
            return True, None
        return True, cls._stream_duration(streams[0], fallback_fps)

    @classmethod
    def _stream_duration(cls, st: dict[str, Any], fallback_fps: float) -> float | None:
        raw_dur = st.get("duration")
        if raw_dur not in (None, "", "N/A"):
            try:
                d = float(raw_dur)
                if d > 0 and math.isfinite(d):
                    return d
            except (TypeError, ValueError):
                pass
        raw_frames = st.get("nb_frames")
        if raw_frames not in (None, "", "N/A"):
            try:
                frames = float(raw_frames)
                fps = cls._parse_fps(st.get("avg_frame_rate") or st.get("r_frame_rate"), fallback=fallback_fps)
                if frames > 0 and fps > 0:
                    return frames / fps
            except (TypeError, ValueError):
                pass
        return None

    @classmethod
    def _probe_source_streams(
        cls, file_path: str, fallback_fps: float = 24.0, *, timeout: float | None = None
    ) -> tuple[bool, float | None, bool]:
        """One FFprobe of a source: (probe ok, first video stream duration, has an audio stream)."""
        if not shutil.which("ffprobe") or not os.path.isfile(file_path):
            return False, None, False
        cmd = [
            "ffprobe", "-v", "error",
            "-show_entries", "stream=codec_type,duration,nb_frames,avg_frame_rate,r_frame_rate",
            "-of", "json", str(file_path),
        ]
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                check=False,
                timeout=_FFPROBE_TIMEOUT_SECONDS if timeout is None else timeout,
            )
        except (OSError, subprocess.TimeoutExpired):
            return False, None, False
        if proc.returncode != 0:
            return False, None, False
        try:
            data = json.loads(proc.stdout or "{}")
        except json.JSONDecodeError:
            return False, None, False
        streams = [s for s in (data.get("streams") or []) if isinstance(s, dict)]
        video = next((s for s in streams if s.get("codec_type") == "video"), None)
        has_audio = any(s.get("codec_type") == "audio" for s in streams)
        duration = cls._stream_duration(video, fallback_fps) if video is not None else None
        return True, duration, has_audio

    @classmethod
    def probe_sources_have_audio(
        cls, paths: list[str], *, budget_seconds: float
    ) -> dict[str, bool | None]:
        """Map each source path to whether it carries an audio stream (None: unknown).

        Blocking; bounded by one overall deadline so a long timeline cannot hold a request.
        Paths not probed before the deadline (or failing to probe) map to None.
        """
        results: dict[str, bool | None] = {}
        deadline = time.monotonic() + max(0.0, budget_seconds)
        for path in paths:
            if path in results:
                continue
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                results[path] = None
                continue
            ok, _duration, has_audio = cls._probe_source_streams(
                path, timeout=min(_FFPROBE_TIMEOUT_SECONDS, remaining)
            )
            results[path] = has_audio if ok else None
        return results

    @classmethod
    def _measure_max_volume(cls, out_path: str, timeout: float) -> tuple[float | None, str | None]:
        """Peak level of the first audio stream via FFmpeg volumedetect: (dB, problem)."""
        cmd = [
            "ffmpeg", "-hide_banner", "-nostdin", "-nostats", "-v", "info",
            "-protocol_whitelist", "file,pipe", "-i", out_path,
            "-map", "0:a:0", "-vn", "-sn", "-af", "volumedetect", "-f", "null", "-",
        ]
        try:
            result = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=timeout)
        except (OSError, subprocess.TimeoutExpired) as exc:
            return None, f"volumedetect could not run: {type(exc).__name__}"
        if result.returncode != 0:
            return None, f"volumedetect failed: {cls._stderr_tail(result.stderr)}"
        match = _MAX_VOLUME_RE.search(result.stderr or "")
        if match is None:
            return None, "volumedetect reported no max_volume."
        value = match.group(1)
        return (float("-inf") if value == "-inf" else float(value)), None

    @classmethod
    def verify_output(cls, out_path: str, plan: ExportPlan) -> dict[str, Any]:
        """Probe the written file with ffprobe and compare it with what the plan promised.

        All verification subprocesses share one deadline (Settings.export_verify_budget_seconds),
        which the export job timeout already accounts for.
        """
        deadline = time.monotonic() + float(settings.export_verify_budget_seconds)

        def remaining_timeout() -> float:
            return max(0.001, min(_FFPROBE_TIMEOUT_SECONDS, deadline - time.monotonic()))

        probe_cmd = [
            "ffprobe", "-v", "error",
            "-show_entries", "stream=codec_type,codec_name,width,height,duration",
            "-show_entries", "format=duration",
            "-of", "json", out_path,
        ]
        meta: dict[str, Any] = {
            "valid": False,
            "probed_by": "ffprobe",
            "expected_duration_seconds": plan.expected_duration,
            "expected_width": plan.width,
            "expected_height": plan.height,
            "expects_audible_audio": plan.expects_audible_audio,
            "clip_has_audio": list(plan.clip_has_audio),
            "problems": [],
        }
        problems: list[str] = meta["problems"]
        try:
            result = subprocess.run(
                probe_cmd, capture_output=True, text=True, check=False, timeout=remaining_timeout()
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            problems.append(f"ffprobe could not run: {type(exc).__name__}")
            return meta
        if result.returncode != 0:
            problems.append(f"ffprobe failed: {cls._stderr_tail(result.stderr)}")
            return meta
        try:
            payload = json.loads(result.stdout or "{}")
        except json.JSONDecodeError:
            problems.append("ffprobe returned invalid JSON.")
            return meta

        streams = payload.get("streams") or []
        video = next((s for s in streams if s.get("codec_type") == "video"), None)
        audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
        if video is None:
            problems.append("Output has no video stream.")
        else:
            meta.update({
                "codec_name": video.get("codec_name"),
                "width": video.get("width"),
                "height": video.get("height"),
            })
            if video.get("codec_name") != "h264":
                problems.append(f"Video codec is {video.get('codec_name')!r}, expected 'h264'.")
            if (video.get("width"), video.get("height")) != (plan.width, plan.height):
                problems.append(
                    f"Output is {video.get('width')}x{video.get('height')}, expected {plan.width}x{plan.height}."
                )
        if audio is None:
            problems.append("Output has no audio stream.")
        else:
            meta["audio_codec"] = audio.get("codec_name")
            if audio.get("codec_name") != "aac":
                problems.append(f"Audio codec is {audio.get('codec_name')!r}, expected 'aac'.")

        subtitle = next((s for s in streams if s.get("codec_type") == "subtitle"), None)
        if plan.has_subtitles:
            if subtitle is None:
                problems.append("Output has no subtitle stream.")
            else:
                meta["subtitle_codec"] = subtitle.get("codec_name")
                if subtitle.get("codec_name") != "mov_text":
                    problems.append(f"Subtitle codec is {subtitle.get('codec_name')!r}, expected 'mov_text'.")
        elif subtitle is not None:
            meta["subtitle_codec"] = subtitle.get("codec_name")

        try:
            duration = float((payload.get("format") or {}).get("duration"))
        except (TypeError, ValueError):
            duration = 0.0
        meta["duration_seconds"] = round(duration, 3)
        tolerance = max(_VERIFY_MIN_TOLERANCE_SECONDS, plan.expected_duration * _VERIFY_RELATIVE_TOLERANCE)
        if duration <= 0:
            problems.append("Output duration could not be read.")
        elif abs(duration - plan.expected_duration) > tolerance:
            problems.append(
                f"Output is {duration:.2f}s long, expected about {plan.expected_duration:.2f}s."
            )

        ok_v_probe, v_dur = cls._probe_video_stream_duration(
            out_path, fallback_fps=float(plan.fps), timeout=remaining_timeout()
        )
        if ok_v_probe:
            if v_dur is None or abs(v_dur - plan.expected_duration) > tolerance:
                problems.append(
                    f"Video stream duration ({v_dur}s) does not match expected timeline duration ({plan.expected_duration}s)."
                )
            else:
                meta["video_duration_seconds"] = round(v_dur, 3)

        if audio is not None:
            a_dur = cls._stream_duration(audio, float(plan.fps))
            if a_dur is None:
                problems.append("Audio stream duration could not be read.")
            else:
                meta["audio_duration_seconds"] = round(a_dur, 3)
                if abs(a_dur - plan.expected_duration) > tolerance:
                    problems.append(
                        f"Audio stream is {a_dur:.2f}s long, expected about {plan.expected_duration:.2f}s."
                    )
            if plan.expects_audible_audio:
                if deadline - time.monotonic() <= 0:
                    problems.append("Output verification budget exhausted before the loudness check.")
                else:
                    max_db, problem = cls._measure_max_volume(out_path, remaining_timeout())
                    if problem:
                        problems.append(problem)
                    else:
                        # JSON has no -inf: an infinitely quiet peak is stored as null.
                        meta["audio_max_volume_db"] = (
                            max_db if max_db is not None and math.isfinite(max_db) else None
                        )
                        if max_db is None or max_db <= _AUDIBLE_MIN_MAX_VOLUME_DB:
                            problems.append(
                                f"Output audio is silent (max_volume {max_db} dB) although the "
                                "timeline mixes an unmuted music/voice track."
                            )

        meta["valid"] = not problems
        return meta

    @staticmethod
    def render_title_card_image(
        width: int,
        height: int,
        text: str,
        output_path: str,
        *,
        font_path: str | None = None,
    ) -> None:
        """Render a centered title on black, wrapping and shrinking by measured pixel bounds."""
        from PIL import Image, ImageDraw, ImageFont

        if not text.strip():
            raise ValueError("Title card text must not be empty.")
        if len(text) > MAX_TITLE_CARD_TEXT_CHARS:
            raise ValueError(
                f"Title card text exceeds {MAX_TITLE_CARD_TEXT_CHARS} characters."
            )
        if width < 16 or height < 16:
            raise ValueError("Title card dimensions must be at least 16×16 pixels.")

        img = Image.new("RGB", (width, height), color=(0, 0, 0))
        draw = ImageDraw.Draw(img)
        fpath = font_path or _FONT_PATH
        max_text_width = max(1, int(width * 0.86))
        max_text_height = max(1, int(height * 0.72))

        def get_font(size: int):
            if fpath and os.path.isfile(fpath):
                try:
                    return ImageFont.truetype(fpath, size)
                except OSError:
                    pass
            return ImageFont.load_default()

        def wrap_paragraph(paragraph: str, font: Any) -> list[str]:
            words = paragraph.split()
            if not words:
                return [""]
            lines: list[str] = []
            current = ""

            for word in words:
                # Split unbroken strings too; wrapping by character count would still clip
                # wide glyphs and does not adapt to the selected output resolution.
                if draw.textlength(word, font=font) > max_text_width:
                    if current:
                        lines.append(current)
                        current = ""
                    piece = ""
                    for character in word:
                        candidate = piece + character
                        if piece and draw.textlength(candidate, font=font) > max_text_width:
                            lines.append(piece)
                            piece = character
                        else:
                            piece = candidate
                    current = piece
                    continue

                candidate = word if not current else f"{current} {word}"
                if not current or draw.textlength(candidate, font=font) <= max_text_width:
                    current = candidate
                else:
                    lines.append(current)
                    current = word

            if current:
                lines.append(current)
            return lines

        normalized_text = text.replace("\r\n", "\n").replace("\r", "\n")
        font_size = max(16, min(120, int(height * 0.055)))
        while True:
            font = get_font(font_size)
            spacing = max(2, int(font_size * 0.22))
            lines = [
                line
                for paragraph in normalized_text.split("\n")
                for line in wrap_paragraph(paragraph, font)
            ]
            wrapped_text = "\n".join(lines) or text
            bbox = draw.multiline_textbbox(
                (0, 0), wrapped_text, font=font, spacing=spacing, align="center"
            )
            text_width = bbox[2] - bbox[0]
            text_height = bbox[3] - bbox[1]
            if text_width <= max_text_width and text_height <= max_text_height:
                break
            if font_size <= 8:
                raise ValueError("Title card text does not fit within the safe frame.")
            font_size = max(8, font_size - 2)

        draw.multiline_text(
            (width // 2, height // 2),
            wrapped_text,
            fill=(255, 255, 255),
            font=font,
            anchor="mm",
            spacing=spacing,
            align="center",
        )
        img.save(output_path, format="PNG")

    @classmethod
    def render_and_probe_mp4(
        cls,
        *,
        output_dir: str,
        export_id: str,
        fps: int,
        resolution: str,
        clips: list[ExportClip],
        title_card: dict[str, Any] | None = None,
        subtitle_content: str | None = None,
        subtitle_format: str = "srt",
        cancel_event: threading.Event | None = None,
        timeout_seconds: float | None = None,
        audio_tracks: list[ExportAudioTrack] | None = None,
    ) -> tuple[str, int, str, list[str], dict[str, Any]]:
        """
        Really render the timeline with FFmpeg and verify the result with FFprobe.

        Raises ExportError when FFmpeg/FFprobe are missing, FFmpeg fails, or the output does not
        match the plan. It never fabricates an MP4 or reports an unverified file as valid.

        Blocking; call it from a worker thread. ``cancel_event`` (optional) lets the caller
        stop the render: once it is set the FFmpeg child is killed, the partial output is
        removed and ExportCanceledError is raised. ``timeout_seconds`` overrides the default
        render deadline (ExportError 504 on expiry).
        """
        if not (shutil.which("ffmpeg") and shutil.which("ffprobe")):
            raise ExportError(
                "FFmpeg và FFprobe chưa được cài trên máy chủ nên chưa thể export video.",
                status_code=503,
            )

        os.makedirs(output_dir, exist_ok=True)
        out_path = os.path.join(output_dir, f"{export_id}.mp4")

        sub_path: str | None = None
        title_img_path: str | None = None

        try:
            if subtitle_content and subtitle_content.strip():
                safe_ext = "vtt" if str(subtitle_format).lower() in ("vtt", "webvtt") else "srt"
                sub_path = os.path.join(output_dir, f".{export_id}_sub.{safe_ext}")
                try:
                    with open(sub_path, "w", encoding="utf-8") as f:
                        f.write(subtitle_content)
                except OSError as exc:
                    raise ExportError(f"Không thể ghi file phụ đề tạm thời: {exc}", status_code=500) from exc

            try:
                title_config = normalize_title_card(title_card)
            except ValueError as exc:
                raise ExportError(str(exc), status_code=422) from exc

            if title_config.duration_seconds > 0:
                safe_res = cls.resolve_resolution("", resolution)
                w, h = (int(v) for v in safe_res.split("x"))
                title_img_path = os.path.join(output_dir, f".{export_id}_title.png")
                try:
                    cls.render_title_card_image(w, h, title_config.text, title_img_path)
                except ValueError as exc:
                    raise ExportError(f"Không thể render ảnh title card: {exc}", status_code=422) from exc
                except Exception as exc:
                    raise ExportError(
                        f"Không thể render ảnh title card: {type(exc).__name__}.", status_code=500
                    ) from exc

            plan_kwargs: dict[str, Any] = {}
            if cls._accepts_kwarg(cls.build_export_plan, "title_card") and title_card:
                plan_kwargs["title_card"] = title_card
            if cls._accepts_kwarg(cls.build_export_plan, "title_image_path") and title_img_path:
                plan_kwargs["title_image_path"] = title_img_path
            if cls._accepts_kwarg(cls.build_export_plan, "subtitle_path") and sub_path:
                plan_kwargs["subtitle_path"] = sub_path
            if audio_tracks:
                # Never dropped silently: a plan builder without audio support fails loudly.
                plan_kwargs["audio_tracks"] = audio_tracks

            plan = cls.build_export_plan(
                clips,
                out_path,
                fps,
                resolution,
                **plan_kwargs,
            )

            deadline = float(timeout_seconds) if timeout_seconds is not None else _FFMPEG_TIMEOUT_SECONDS
            try:
                returncode, stderr = cls._run_render(plan.args, deadline, cancel_event)
            except subprocess.TimeoutExpired as exc:
                cls._discard(out_path)
                raise ExportError("FFmpeg bị quá thời gian khi export.", status_code=504, ffmpeg_args=plan.args) from exc
            except ExportCanceledError as exc:
                cls._discard(out_path)
                exc.ffmpeg_args = plan.args
                raise
            except OSError as exc:
                cls._discard(out_path)
                raise ExportError(
                    f"Không chạy được FFmpeg: {type(exc).__name__}.", status_code=503, ffmpeg_args=plan.args
                ) from exc

            if returncode != 0 or not os.path.isfile(out_path):
                cls._discard(out_path)
                raise ExportError(
                    f"FFmpeg export thất bại (exit {returncode}): {cls._stderr_tail(stderr)}",
                    ffmpeg_args=plan.args,
                )
            if cancel_event is not None and cancel_event.is_set():
                cls._discard(out_path)
                raise ExportCanceledError(ffmpeg_args=plan.args)

            try:
                probe_meta = cls.verify_output(out_path, plan)
            except ExportError:
                # The hardened verifier raises instead of returning valid=False; do not leave the
                # rejected MP4 on disk.
                cls._discard(out_path)
                raise
            probe_meta["notes"] = plan.notes
            if probe_meta["valid"] and (any(plan.clip_has_audio) or plan.expects_audible_audio):
                probe_meta["loudness"] = cls._normalize_loudness(out_path, _LOUDNESS_TIMEOUT_SECONDS)
            if not probe_meta["valid"]:
                cls._discard(out_path)
                raise ExportError(
                    "File export không vượt qua kiểm tra FFprobe: " + "; ".join(probe_meta["problems"]),
                    ffmpeg_args=plan.args,
                    probe_meta=probe_meta,
                )

            digest = hashlib.sha256()
            size = 0
            with open(out_path, "rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
                    size += len(chunk)
            return out_path, size, digest.hexdigest(), plan.args, probe_meta
        finally:
            if sub_path and os.path.exists(sub_path):
                cls._discard(sub_path)
            if title_img_path and os.path.exists(title_img_path):
                cls._discard(title_img_path)

    @classmethod
    def _normalize_loudness(cls, out_path: str, timeout: float) -> dict[str, Any]:
        """Bring the export to _TARGET_LUFS with one constant gain (two-pass loudnorm, linear).

        Each muse.ai clip brings its own level: a 30 s export measured -19 LUFS with a 26 LU
        range (review 2026-12-18). A constant gain keeps the mix as it is (no pumping); a silent
        or unmeasurable film is left alone, since loudnorm would lift silence into noise. The
        video stream is copied. Returns what was measured and done; never fails the export.
        """
        measure = [
            "ffmpeg", "-hide_banner", "-nostdin", "-i", out_path, "-map", "0:a:0", "-vn", "-sn",
            "-af", f"loudnorm=I={_TARGET_LUFS}:TP={_TARGET_TP}:LRA={_TARGET_LRA}:print_format=json",
            "-f", "null", "-",
        ]
        try:
            res = subprocess.run(measure, capture_output=True, text=True, check=False, timeout=timeout)
            stats = json.loads(res.stderr[res.stderr.rindex("{"):res.stderr.rindex("}") + 1])
            measured = {k: float(stats[k]) for k in ("input_i", "input_tp", "input_lra", "input_thresh")}
        except (OSError, subprocess.TimeoutExpired, ValueError, KeyError) as exc:
            return {"applied": False, "reason": f"measure failed: {type(exc).__name__}"}
        result: dict[str, Any] = {"input_lufs": measured["input_i"], "input_lra": measured["input_lra"]}
        if not math.isfinite(measured["input_i"]) or measured["input_i"] < _SILENT_LUFS:
            return {**result, "applied": False, "reason": "silent"}
        if abs(measured["input_i"] - _TARGET_LUFS) < 0.5:
            return {**result, "applied": False, "reason": "already at target"}
        tmp = f"{out_path}.loud.mp4"
        apply = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", out_path,
            "-map", "0", "-c", "copy", "-c:a", "aac", "-b:a", "128k",
            "-af", (
                f"loudnorm=I={_TARGET_LUFS}:TP={_TARGET_TP}:LRA={_TARGET_LRA}"
                f":measured_I={measured['input_i']}:measured_TP={measured['input_tp']}"
                f":measured_LRA={measured['input_lra']}:measured_thresh={measured['input_thresh']}"
                f":linear=true,aresample={_AUDIO_SAMPLE_RATE}"
            ),
            "-movflags", "+faststart", tmp,
        ]
        try:
            res = subprocess.run(apply, capture_output=True, text=True, check=False, timeout=timeout)
        except (OSError, subprocess.TimeoutExpired) as exc:
            cls._discard(tmp)
            return {**result, "applied": False, "reason": f"apply failed: {type(exc).__name__}"}
        if res.returncode != 0 or not os.path.isfile(tmp):
            cls._discard(tmp)
            return {**result, "applied": False, "reason": f"apply failed: {cls._stderr_tail(res.stderr)}"}
        os.replace(tmp, out_path)
        return {**result, "applied": True, "target_lufs": _TARGET_LUFS}

    @staticmethod
    def _run_render(
        args: list[str], timeout_seconds: float, cancel_event: threading.Event | None
    ) -> tuple[int, str]:
        """Run FFmpeg (argv list, no shell) and return (returncode, stderr text).

        Without a cancel event this is a plain subprocess.run with a timeout. With one,
        the child is polled and killed as soon as the event is set or the deadline passes,
        so a cancelled worker job never leaves a stray FFmpeg process behind.
        """
        if cancel_event is None:
            proc = subprocess.run(args, capture_output=True, text=True, check=False, timeout=timeout_seconds)
            return proc.returncode, proc.stderr or ""
        if cancel_event.is_set():
            raise ExportCanceledError()
        # stderr goes to a temp file so a chatty child can never block on a full pipe.
        with tempfile.TemporaryFile(mode="w+b") as stderr_file:
            child = subprocess.Popen(
                args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=stderr_file
            )
            try:
                deadline = time.monotonic() + timeout_seconds
                while True:
                    try:
                        returncode = child.wait(timeout=_CANCEL_POLL_SECONDS)
                        break
                    except subprocess.TimeoutExpired:
                        pass
                    if cancel_event.is_set():
                        raise ExportCanceledError()
                    if time.monotonic() >= deadline:
                        raise subprocess.TimeoutExpired(args, timeout_seconds)
            finally:
                _stop_child(child)
            stderr_file.seek(0)
            # Only the tail is ever reported; never read an unbounded log into memory.
            stderr_file.seek(max(0, os.fstat(stderr_file.fileno()).st_size - 64 * 1024))
            stderr = stderr_file.read().decode("utf-8", errors="replace")
        return returncode, stderr

    @staticmethod
    def _discard(path: str) -> None:
        try:
            os.unlink(path)
        except OSError:
            pass
