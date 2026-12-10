"""Timeline assemble and export-launch use cases (M6), shared by HTTP routes and workflow executors.

The FFmpeg render itself runs in the ARQ worker (``process_export_job``); this module only
validates the timeline, resolves the project-owned media files and persists the sequence /
QUEUED export job. Scheduling the export on Redis is left to the caller, after commit.
"""

from __future__ import annotations

import asyncio
import logging
import math
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from typing import Any

from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import settings
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import (
    ExportJobRecord,
    ExportJobState,
    TimelineClipRecord,
    TimelineSequenceRecord,
    TimelineTrackRecord,
)
from muse_orchestrator.services import timeline_service
from muse_orchestrator.services.asset_storage import (
    AssetStorageError,
    LocalAssetStorage,
)
from muse_orchestrator.services.generation_guards import request_snapshot_of
from muse_orchestrator.services.post_camera_move import from_snapshot
from muse_orchestrator.services.timeline_service import (
    ExportAudioTrack,
    ExportClip,
    TimelineValidationService,
)

logger = logging.getLogger(__name__)

# Enforced by the use case (not as schema maxItems) so the OpenAPI contract is unchanged.
MAX_TIMELINE_CLIPS = 500
MAX_TIMELINE_AUDIO_TRACKS = timeline_service.MAX_EXPORT_AUDIO_TRACKS
# Wall-clock budget for probing clip sources for an audio stream while assembling; sources
# not probed in time are reported as unknown (source_has_audio = null), never guessed.
ASSEMBLE_AUDIO_PROBE_BUDGET_SECONDS = 15.0

TIMELINE_NOT_FOUND_MESSAGE = "Project chưa có Timeline Sequence nào."
EXPORT_SEQUENCE_NOT_FOUND_MESSAGE = "Không tìm thấy Timeline Sequence để Export."

ClipResolver = Callable[
    [StudioRepository, str, str], Awaitable[tuple[list[ExportClip], list[str]]]
]


def _unprocessable(detail: str) -> ApplicationError:
    return ApplicationError(422, detail)


async def validate_custom_clip_ownership(
    project_id: str,
    position: int,
    clip: dict[str, Any],
    repository: StudioRepository,
) -> None:
    """Reject clips that reference another project's shot/take/asset or mismatched pairs."""

    def reject(reason: str) -> ApplicationError:
        return _unprocessable(f"custom_clips[{position}]: {reason}")

    shot_id = clip.get("shot_id")
    take_id = clip.get("take_id")
    asset_id = clip.get("asset_id")
    if shot_id is not None:
        shot = await repository.get_shot(shot_id)
        if shot is None or shot.project_id != project_id:
            raise reject("shot_id không thuộc dự án này.")
    if take_id is not None:
        take = await repository.get_timeline_shot_take(take_id)
        if take is None or take.project_id != project_id:
            raise reject("take_id không thuộc dự án này.")
        if shot_id is not None and take.shot_id != shot_id:
            raise reject("take_id không thuộc shot_id đã chọn.")
        if asset_id is not None and take.asset_id != asset_id:
            raise reject("asset_id không khớp với asset của take_id.")
    if asset_id is not None:
        asset = await repository.get_asset(asset_id)
        if asset is None or asset.project_id != project_id:
            raise reject("asset_id không thuộc dự án này.")


async def _clip_source_path(
    repository: StudioRepository, project_id: str, clip: dict[str, Any], storage: LocalAssetStorage
) -> str | None:
    """File of the clip's video asset inside MEDIA_ROOT, or None (never another project's)."""
    asset_id = clip.get("asset_id")
    if not asset_id and isinstance(clip.get("take_id"), str):
        take = await repository.get_timeline_shot_take(clip["take_id"])
        asset_id = take.asset_id if take is not None and take.project_id == project_id else None
    asset = await repository.get_asset(asset_id) if asset_id else None
    if asset is None or asset.project_id != project_id or not asset.mime_type.startswith("video/"):
        return None
    try:
        return str(storage.resolve_safe_path(asset.storage_rel_path))
    except AssetStorageError:
        return None


async def annotate_source_audio(
    repository: StudioRepository, project_id: str, clip_dicts: list[dict[str, Any]]
) -> None:
    """Set ``source_has_audio`` on every clip from a bounded FFprobe of its source file."""
    storage = LocalAssetStorage(settings.media_root)
    paths = [await _clip_source_path(repository, project_id, clip, storage) for clip in clip_dicts]
    probed = await asyncio.to_thread(
        TimelineValidationService.probe_sources_have_audio,
        [path for path in paths if path],
        budget_seconds=ASSEMBLE_AUDIO_PROBE_BUDGET_SECONDS,
    )
    for clip, path in zip(clip_dicts, paths):
        clip["source_has_audio"] = probed.get(path) if path else None


def _clip_record_to_manifest_item(row: TimelineClipRecord) -> dict[str, Any]:
    """Reconstruct one manifest clip from its normalized database row."""
    transition = row.transition_type
    if transition not in {"hard_cut", "cross_dissolve"}:
        transition = "hard_cut"
    return {
        "shot_id": row.shot_id,
        "take_id": row.take_id,
        "asset_id": row.asset_id,
        "first_frame_asset_id": None,
        "last_frame_asset_id": None,
        "source_has_audio": None,
        "order_index": row.order_index,
        "start_time_seconds": row.start_time_seconds,
        "source_duration_seconds": row.source_duration_seconds,
        "trim_start_seconds": row.trim_start_seconds,
        "trim_end_seconds": row.trim_end_seconds,
        "effective_duration_seconds": row.effective_duration_seconds,
        "transition_type": transition,
        "transition_duration_seconds": row.transition_duration_seconds,
        "volume": row.volume,
        "fade_in_seconds": row.fade_in_seconds,
        "fade_out_seconds": row.fade_out_seconds,
    }


def _audio_track_record_to_manifest_item(row: TimelineTrackRecord) -> dict[str, Any] | None:
    """Reconstruct an audio manifest item from a persisted track row."""
    if row.track_type not in {"audio", "voice_over", "music"}:
        return None
    clip = row.clips_json[0] if row.clips_json and isinstance(row.clips_json[0], dict) else {}
    return {
        "track_type": row.track_type,
        "name": row.name,
        "asset_id": clip.get("asset_id"),
        "volume": row.volume,
        "fade_in_seconds": clip.get("fade_in_seconds", 0.0),
        "fade_out_seconds": clip.get("fade_out_seconds", 0.0),
        "muted": row.muted,
    }


async def normalize_timeline_manifest(
    seq: TimelineSequenceRecord,
    repository: StudioRepository,
) -> dict[str, Any]:
    """Fill legacy manifests from sequence columns and normalized child records.

    Older rows can have an empty/default manifest_json. Returning that raw value
    through TimelineManifestOut would turn a previously successful GET into a
    500 response-validation error. Use persisted sequence/clip/track records as
    the source of truth for any missing top-level manifest data.
    """
    raw = seq.manifest_json if isinstance(seq.manifest_json, dict) else {}
    clip_rows = await repository.list_timeline_clips(seq.id)
    track_rows = await repository.list_timeline_tracks(seq.id)

    video_clips = raw.get("video_clips")
    if not isinstance(video_clips, list) or (not video_clips and clip_rows):
        video_clips = [_clip_record_to_manifest_item(row) for row in clip_rows]

    normalized_clips: list[dict[str, Any]] = []
    for item in video_clips:
        if not isinstance(item, dict):
            continue
        clip_item = dict(item)
        if (
            clip_item.get("first_frame_asset_id") is None or clip_item.get("last_frame_asset_id") is None
        ) and isinstance(clip_item.get("take_id"), str):
            take = await repository.get_timeline_shot_take(clip_item["take_id"])
            if take is not None and take.project_id != seq.project_id:
                take = None  # never surface frame ids of another project's take
            if clip_item.get("first_frame_asset_id") is None:
                clip_item["first_frame_asset_id"] = take.first_frame_asset_id if take else None
            if clip_item.get("last_frame_asset_id") is None:
                clip_item["last_frame_asset_id"] = take.last_frame_asset_id if take else None
        else:
            clip_item.setdefault("first_frame_asset_id", None)
            clip_item.setdefault("last_frame_asset_id", None)
        if not isinstance(clip_item.get("source_has_audio"), bool):
            clip_item["source_has_audio"] = None  # legacy sequence: unknown, never guessed
        normalized_clips.append(clip_item)

    audio_tracks = raw.get("audio_tracks")
    persisted_audio_tracks = [
        item
        for row in track_rows
        if (item := _audio_track_record_to_manifest_item(row)) is not None
    ]
    if not isinstance(audio_tracks, list) or (not audio_tracks and persisted_audio_tracks):
        audio_tracks = persisted_audio_tracks

    title_card = raw.get("title_card")
    if not isinstance(title_card, dict):
        title_card = seq.title_card_json if isinstance(seq.title_card_json, dict) else {}

    subtitle_format = raw.get("subtitle_format")
    if subtitle_format not in {"srt", "vtt"}:
        subtitle_format = seq.subtitle_format if seq.subtitle_format in {"srt", "vtt"} else "srt"

    subtitle_content = raw.get("subtitle_content")
    if not isinstance(subtitle_content, str):
        subtitle_content = seq.subtitle_content or ""

    return {
        "sequence_id": raw.get("sequence_id") or seq.id,
        "project_id": raw.get("project_id") or seq.project_id,
        "aspect_ratio": raw.get("aspect_ratio") or seq.aspect_ratio,
        "fps": raw.get("fps") if raw.get("fps") is not None else seq.fps,
        "resolution": raw.get("resolution") or seq.resolution_profile,
        "total_duration_seconds": (
            raw.get("total_duration_seconds")
            if raw.get("total_duration_seconds") is not None
            else seq.total_duration_seconds
        ),
        "title_card": title_card,
        "subtitle_format": subtitle_format,
        "has_subtitles": (
            raw.get("has_subtitles")
            if raw.get("has_subtitles") is not None
            else bool((seq.subtitle_content or "").strip())
        ),
        "subtitle_content": subtitle_content,
        "video_clips": normalized_clips,
        "audio_tracks": audio_tracks,
    }


async def resolve_export_clips(
    repository: StudioRepository, project_id: str, sequence_id: str
) -> tuple[list[ExportClip], list[str]]:
    """Map the sequence's clip rows to real video files that belong to this project."""
    rows = await repository.list_timeline_clips(sequence_id)
    storage = LocalAssetStorage(settings.media_root)
    clips: list[ExportClip] = []
    unresolved: list[str] = []
    for position, row in enumerate(rows):
        asset_id = row.asset_id
        take = await repository.get_timeline_shot_take(row.take_id) if row.take_id else None
        if take is not None and take.project_id != project_id:
            take = None
        if not asset_id and take is not None:
            asset_id = take.asset_id
        asset = await repository.get_asset(asset_id) if asset_id else None
        if asset is None or asset.project_id != project_id or not asset.mime_type.startswith("video/"):
            unresolved.append(f"clip #{row.order_index}: không có asset video thuộc project này")
            continue
        try:
            path = storage.resolve_safe_path(asset.storage_rel_path)
        except AssetStorageError:
            unresolved.append(f"clip #{row.order_index}: file asset không còn trên đĩa")
            continue
        clips.append(
            ExportClip(
                path=str(path),
                effective_duration=row.effective_duration_seconds,
                trim_start=row.trim_start_seconds,
                transition_type=row.transition_type,
                transition_duration=row.transition_duration_seconds,
                start_time=row.start_time_seconds,
                volume=row.volume,
                fade_in=row.fade_in_seconds,
                fade_out=row.fade_out_seconds,
                **await _post_move_fields(repository, take, row, rows[position + 1] if position + 1 < len(rows) else None),
            )
        )
    return clips, unresolved


async def _post_move_fields(
    repository: StudioRepository, take: Any, row: Any, next_row: Any
) -> dict[str, Any]:
    """The push-in or pull-out the take's task left to the export (services/post_camera_move.py).

    A take rendered for it has a still camera. When the next clip is a shot frame-chained from this
    one, it opens on this take's raw last frame, so scaling this clip would break the seam: skipped.
    """
    if take is None or not take.task_id or _asset_differs(take, row):
        return {}
    task = await repository.get_generation_task(take.task_id)
    move = from_snapshot((request_snapshot_of(task) or {}).get("post_camera_move")) if task else None
    if move is None:
        return {}
    if next_row is not None and next_row.shot_id and row.shot_id:
        following = await repository.get_shot(next_row.shot_id)
        if following is not None and following.continuity_mode == "frame_chain" and following.previous_shot_id == row.shot_id:
            # The take was rendered with a still camera; the move is lost to keep the seam. Recompiling
            # the shot now keeps the model's move, so a new take moves again.
            logger.info("Export-time camera move of shot %s skipped: the next shot is frame-chained from it", row.shot_id)
            return {}
    return {"post_move_direction": move.direction, "post_move_scale": move.scale}


def _asset_differs(take: Any, row: Any) -> bool:
    """The clip shows another file than the take (an operator-picked asset): no move applies."""
    return bool(row.asset_id) and row.asset_id != take.asset_id


def _finite_track_number(item: dict[str, Any], key: str, default: float) -> float | None:
    value = item.get(key, default)
    if value is None:
        return default
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number >= 0 else None


async def resolve_export_audio_tracks(
    repository: StudioRepository, project_id: str, audio_tracks: list[Any]
) -> tuple[list[ExportAudioTrack], list[str]]:
    """Map unmuted audio tracks to audio files of this project, like clips are resolved.

    Muted tracks are skipped; a track without an asset is not rendered and is reported via
    unsupported_features. Anything else that cannot be resolved blocks the export.
    """
    storage = LocalAssetStorage(settings.media_root)
    tracks: list[ExportAudioTrack] = []
    unresolved: list[str] = []
    for position, item in enumerate(audio_tracks, start=1):
        if not isinstance(item, dict) or item.get("muted") or not item.get("asset_id"):
            continue
        asset = await repository.get_asset(str(item["asset_id"]))
        if asset is None or asset.project_id != project_id or not asset.mime_type.startswith("audio/"):
            unresolved.append(f"audio track #{position}: không có asset audio thuộc project này")
            continue
        try:
            path = storage.resolve_safe_path(asset.storage_rel_path)
        except AssetStorageError:
            unresolved.append(f"audio track #{position}: file asset không còn trên đĩa")
            continue
        volume = _finite_track_number(item, "volume", 1.0)
        fade_in = _finite_track_number(item, "fade_in_seconds", 0.0)
        fade_out = _finite_track_number(item, "fade_out_seconds", 0.0)
        if volume is None or fade_in is None or fade_out is None:
            unresolved.append(f"audio track #{position}: volume/fade không hợp lệ")
            continue
        tracks.append(ExportAudioTrack(path=str(path), volume=volume, fade_in=fade_in, fade_out=fade_out))
    return tracks, unresolved


def unsupported_export_features(manifest: dict[str, Any]) -> list[str]:
    """Timeline features the exporter does not render, so the caller is never misled.

    Clip audio and audio tracks with an asset are mixed; an unmuted track that has no asset
    yet produces no sound and is reported.
    """
    features: list[str] = []
    if any(
        isinstance(track, dict) and not track.get("muted") and not track.get("asset_id")
        for track in manifest.get("audio_tracks") or []
    ):
        features.append("audio_track_without_asset")
    return features


@dataclass
class ExportLaunchResult:
    job: ExportJobRecord
    sequence_id: str
    aspect_ratio: str
    fps: int
    resolution: str
    unsupported_features: list[str]

    def as_response(self) -> dict[str, Any]:
        return {
            "export_id": self.job.id,
            "sequence_id": self.sequence_id,
            "state": ExportJobState.QUEUED.value,
            "aspect_ratio": self.aspect_ratio,
            "fps": self.fps,
            "resolution": self.resolution,
            "unsupported_features": self.unsupported_features,
        }


class TimelineAssemblyService:
    """Assemble a sequence from selected takes and launch (persist) a QUEUED export job."""

    def __init__(self, repository: StudioRepository) -> None:
        self.repository = repository

    async def assemble(
        self,
        project_id: str,
        values: dict[str, Any],
        *,
        max_clips: int = MAX_TIMELINE_CLIPS,
        max_audio_tracks: int = MAX_TIMELINE_AUDIO_TRACKS,
    ) -> dict[str, Any]:
        """
        Sắp xếp các Shot Takes lên Timeline, hỗ trợ Trim, Reorder, Cross Dissolve,
        Audio/Music/Voice-over tracks, Subtitle SRT/VTT và Title Card (Mục 3.9 & M6 PRD).

        ``values`` are already validated request values (``TimelineAssembleIn`` dumped):
        ``custom_clips`` is a list of clip dicts or None, ``audio_tracks`` a list of dicts.
        """
        repository = self.repository
        proj = await repository.get_project(project_id)
        if not proj:
            raise ApplicationError(404, "Project không tồn tại.")

        shots = await repository.list_project_shots(project_id)
        if shots is None:
            raise ApplicationError(404, "Project không tồn tại.")

        custom_clips: list[dict[str, Any]] | None = values.get("custom_clips")
        audio_tracks: list[dict[str, Any]] = list(values.get("audio_tracks") or [])
        title_card: dict[str, Any] = values.get("title_card") or {}
        subtitle_content: str = values.get("subtitle_content") or ""
        subtitle_format: str = values.get("subtitle_format") or "srt"
        default_transition: str = values.get("default_transition") or "hard_cut"
        transition_duration = float(values.get("transition_duration_seconds") or 0.0)

        missing_shot_ids: list[str] = []
        clip_dicts: list[dict[str, Any]] = []

        clip_count = len(custom_clips) if custom_clips is not None else len(shots)
        if clip_count > max_clips:
            raise _unprocessable(f"Timeline vượt giới hạn {max_clips} clip.")
        if len(audio_tracks) > max_audio_tracks:
            raise _unprocessable(f"Timeline vượt giới hạn {max_audio_tracks} audio track.")
        for position, audio in enumerate(audio_tracks):
            if audio.get("asset_id") is not None:
                asset = await repository.get_asset(audio["asset_id"])
                if asset is None or asset.project_id != project_id:
                    raise _unprocessable(f"audio_tracks[{position}]: asset_id không thuộc dự án này.")

        if custom_clips is not None:
            # Người dùng chủ động truyền danh sách clip đã trim/reorder/gap test
            for position, clip in enumerate(custom_clips):
                await validate_custom_clip_ownership(project_id, position, clip, repository)
            for c in sorted(custom_clips, key=lambda x: x["order_index"]):
                clip_dict = dict(c)
                if c.get("take_id") is not None:
                    take = await repository.get_timeline_shot_take(c["take_id"])
                    clip_dict["first_frame_asset_id"] = take.first_frame_asset_id if take else None
                    clip_dict["last_frame_asset_id"] = take.last_frame_asset_id if take else None
                else:
                    clip_dict["first_frame_asset_id"] = None
                    clip_dict["last_frame_asset_id"] = None
                clip_dicts.append(clip_dict)
            for s in shots:
                if not s.selected_take_id:
                    missing_shot_ids.append(s.id)
        else:
            for idx, s in enumerate(shots):
                if not s.selected_take_id:
                    missing_shot_ids.append(s.id)
                    continue
                take = await repository.get_timeline_shot_take(s.selected_take_id)
                if not take:
                    missing_shot_ids.append(s.id)
                    continue
                clip_dicts.append({
                    "shot_id": s.id,
                    "take_id": take.id,
                    "asset_id": take.asset_id,
                    "first_frame_asset_id": take.first_frame_asset_id,
                    "last_frame_asset_id": take.last_frame_asset_id,
                    "order_index": idx + 1,
                    "start_time_seconds": None,
                    "source_duration_seconds": s.duration_seconds,
                    "trim_start_seconds": 0.0,
                    "trim_end_seconds": 0.0,
                    "transition_type": default_transition if idx > 0 else "hard_cut",
                    "transition_duration_seconds": transition_duration if (idx > 0 and default_transition == "cross_dissolve") else 0.0,
                    "volume": 1.0,
                    "fade_in_seconds": 0.0,
                    "fade_out_seconds": 0.0,
                })

        await annotate_source_audio(repository, project_id, clip_dicts)

        # Allowing missing shots means some, never all: a sequence built from no take at all is an
        # empty timeline that only looks like progress.
        if custom_clips is None and not clip_dicts:
            raise _unprocessable(
                "Chưa có shot nào có Selected Take: hãy chọn ít nhất một take trước khi dựng Timeline.",
            )
        if missing_shot_ids and not values.get("allow_missing_shots", True):
            raise _unprocessable(
                f"Không thể dựng Timeline khi còn {len(missing_shot_ids)} shot chưa có Selected Take (allow_missing_shots=False).",
            )

        aspect = values.get("aspect_ratio") or proj.aspect_ratio
        fps = values.get("fps") or proj.fps
        res = TimelineValidationService.resolve_resolution(aspect)

        total_dur, warnings = TimelineValidationService.analyze_clips_and_detect_anomalies(
            clips=clip_dicts,
            missing_shot_ids=missing_shot_ids,
        )

        title_dur = float(title_card.get("duration_seconds", 0.0)) if title_card else 0.0
        total_dur = round(total_dur + title_dur, 3)

        seq_id = f"seq_{uuid.uuid4().hex[:10]}"
        v_track_id = f"trk_v_{uuid.uuid4().hex[:8]}"

        manifest = {
            "sequence_id": seq_id,
            "project_id": project_id,
            "aspect_ratio": aspect,
            "fps": fps,
            "resolution": res,
            "total_duration_seconds": total_dur,
            "title_card": title_card,
            "subtitle_format": subtitle_format,
            "has_subtitles": bool(subtitle_content.strip()),
            "subtitle_content": subtitle_content,
            "video_clips": clip_dicts,
            "audio_tracks": [dict(a) for a in audio_tracks],
        }

        seq = TimelineSequenceRecord(
            id=seq_id,
            project_id=project_id,
            name=values.get("name") or "Master Cut v1",
            aspect_ratio=aspect,
            fps=fps,
            resolution_profile=res,
            total_duration_seconds=total_dur,
            title_card_json=title_card,
            subtitle_format=subtitle_format,
            subtitle_content=subtitle_content,
            warnings_json=warnings,
            manifest_json=manifest,
        )
        v_track = TimelineTrackRecord(
            id=v_track_id,
            sequence_id=seq_id,
            track_index=1,
            track_type="video",
            name="V1 - Main Shot Sequence",
            clips_json=clip_dicts,
        )

        audio_track_rows = [
            TimelineTrackRecord(
                id=f"trk_a_{uuid.uuid4().hex[:8]}",
                sequence_id=seq_id,
                track_index=idx,
                track_type=aud["track_type"],
                name=aud["name"],
                muted=aud["muted"],
                volume=aud["volume"],
                clips_json=[dict(aud)],
            )
            for idx, aud in enumerate(audio_tracks, start=2)
        ]
        clip_rows = [
            TimelineClipRecord(
                id=f"clp_{uuid.uuid4().hex[:8]}",
                sequence_id=seq_id,
                track_id=v_track_id,
                shot_id=c.get("shot_id"),
                take_id=c.get("take_id"),
                asset_id=c.get("asset_id"),
                order_index=c["order_index"],
                start_time_seconds=float(c["start_time_seconds"]),
                source_duration_seconds=float(c["source_duration_seconds"]),
                trim_start_seconds=float(c["trim_start_seconds"]),
                trim_end_seconds=float(c["trim_end_seconds"]),
                effective_duration_seconds=float(c["effective_duration_seconds"]),
                transition_type=c["transition_type"],
                transition_duration_seconds=float(c["transition_duration_seconds"]),
                volume=float(c["volume"]),
                fade_in_seconds=float(c["fade_in_seconds"]),
                fade_out_seconds=float(c["fade_out_seconds"]),
            )
            for c in clip_dicts
        ]
        await repository.create_timeline_bundle(seq, [v_track, *audio_track_rows], clip_rows)

        return {
            "sequence_id": seq.id,
            "name": seq.name,
            "aspect_ratio": seq.aspect_ratio,
            "fps": seq.fps,
            "resolution": seq.resolution_profile,
            "total_duration_seconds": seq.total_duration_seconds,
            "clip_count": len(clip_dicts),
            "audio_track_count": len(audio_tracks),
            "has_subtitles": bool(subtitle_content.strip()),
            "warnings": warnings,
            "manifest": manifest,
            "missing_shot_ids": missing_shot_ids,
        }

    async def get_latest_sequence(self, project_id: str) -> dict[str, Any]:
        seq = await self.repository.get_latest_timeline_sequence(project_id)
        if not seq:
            raise ApplicationError(404, TIMELINE_NOT_FOUND_MESSAGE)

        warnings = seq.warnings_json if isinstance(seq.warnings_json, list) else []
        manifest = await normalize_timeline_manifest(seq, self.repository)
        return {
            "sequence_id": seq.id,
            "name": seq.name,
            "aspect_ratio": seq.aspect_ratio,
            "fps": seq.fps,
            "resolution": seq.resolution_profile,
            "total_duration_seconds": seq.total_duration_seconds,
            "warnings": warnings,
            "manifest": manifest,
        }

    async def launch_export(
        self,
        project_id: str,
        *,
        sequence_id: str | None = None,
        aspect_ratio: str | None = None,
        fps: int | None = None,
        resolution: str | None = None,
        clip_resolver: ClipResolver | None = None,
    ) -> ExportLaunchResult:
        """
        Validate the timeline and persist a QUEUED export job; the caller schedules the
        ARQ worker (process_export_job in workers/queue_worker.py) after this commits. A
        failed render is recorded as a FAILED export job by the worker; no asset is created.
        """
        repository = self.repository
        if sequence_id:
            seq = await repository.get_timeline_sequence(sequence_id)
        else:
            seq = await repository.get_latest_timeline_sequence(project_id)

        if not seq or seq.project_id != project_id:
            raise ApplicationError(404, EXPORT_SEQUENCE_NOT_FOUND_MESSAGE)

        aspect = aspect_ratio or seq.aspect_ratio
        out_fps = fps or seq.fps
        res = TimelineValidationService.resolve_resolution(aspect, resolution)

        resolver = clip_resolver or resolve_export_clips
        clips, unresolved = await resolver(repository, project_id, seq.id)
        if unresolved:
            raise _unprocessable("Không thể export vì còn clip thiếu video: " + "; ".join(unresolved))
        if len(clips) > timeline_service.MAX_EXPORT_CLIPS:
            raise _unprocessable(f"Timeline vượt giới hạn export {timeline_service.MAX_EXPORT_CLIPS} clip.")
        normalized_manifest = await normalize_timeline_manifest(seq, repository)
        raw_audio_tracks = normalized_manifest.get("audio_tracks") or []
        if len(raw_audio_tracks) > timeline_service.MAX_EXPORT_AUDIO_TRACKS:
            raise _unprocessable(
                f"Timeline vượt giới hạn export {timeline_service.MAX_EXPORT_AUDIO_TRACKS} audio track."
            )
        audio_tracks, unresolved_audio = await resolve_export_audio_tracks(
            repository, project_id, raw_audio_tracks
        )
        if unresolved_audio:
            raise _unprocessable(
                "Không thể export vì audio track không hợp lệ: " + "; ".join(unresolved_audio)
            )
        unsupported = unsupported_export_features(normalized_manifest)

        export_id = f"exp_{uuid.uuid4().hex[:10]}"
        job = ExportJobRecord(
            id=export_id,
            project_id=project_id,
            sequence_id=seq.id,
            state=ExportJobState.QUEUED,
            aspect_ratio=aspect,
            fps=out_fps,
            resolution=res,
            video_codec="h264",
            audio_codec="aac",
            manifest_snapshot_json={
                **normalized_manifest,
                # The worker renders from this resolved plan instead of re-reading
                # the timeline; a clip file deleted after launch fails the render.
                "resolved_clips": [asdict(clip) for clip in clips],
                # Same for music / voice-over files (backup restore strips this key, ADR-009).
                "resolved_audio_tracks": [asdict(track) for track in audio_tracks],
                "unsupported_features": unsupported,
            },
        )
        await repository.create_export_job(job)
        return ExportLaunchResult(
            job=job,
            sequence_id=seq.id,
            aspect_ratio=aspect,
            fps=out_fps,
            resolution=res,
            unsupported_features=unsupported,
        )
