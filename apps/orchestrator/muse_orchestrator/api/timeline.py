from __future__ import annotations
from typing import Any, Literal
from typing_extensions import TypeAliasType
from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from muse_orchestrator.api.arq_dispatch import schedule_export_job
from muse_orchestrator.api.dependencies import (
    get_export_job_service,
    get_studio_repository,
    get_timeline_assembly_service,
)
from muse_orchestrator.application import timeline_assembly_service as assembly
from muse_orchestrator.application.export_service import ExportJobService
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.application.timeline_assembly_service import TimelineAssemblyService
from muse_orchestrator.core.security import verify_single_admin
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ExportJobRecord, ExportJobState
from muse_orchestrator.services import timeline_service

router = APIRouter(prefix="/api/v1/projects/{project_id}/timeline", tags=["M6 Timeline Editor & FFmpeg Export"])


MAX_EXPORT_DIMENSION = 4096
MIN_EXPORT_DIMENSION = 16
# Enforced by the use case (not as schema maxItems) so the OpenAPI contract is unchanged.
MAX_TIMELINE_CLIPS = assembly.MAX_TIMELINE_CLIPS
MAX_TIMELINE_AUDIO_TRACKS = assembly.MAX_TIMELINE_AUDIO_TRACKS
ASSEMBLE_AUDIO_PROBE_BUDGET_SECONDS = assembly.ASSEMBLE_AUDIO_PROBE_BUDGET_SECONDS
# Kept as module attributes so callers (and tests) can substitute the clip resolver.
_resolve_export_clips = assembly.resolve_export_clips


class ClipEditItemIn(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    shot_id: str | None = None
    take_id: str | None = None
    asset_id: str | None = None
    order_index: int
    start_time_seconds: float | None = Field(default=None, ge=0.0, le=86400.0)
    source_duration_seconds: float = Field(default=5.0, ge=0.2, le=600.0)
    trim_start_seconds: float = Field(default=0.0, ge=0.0, le=600.0)
    trim_end_seconds: float = Field(default=0.0, ge=0.0, le=600.0)
    transition_type: str = Field(default="hard_cut", pattern=r"^(hard_cut|cross_dissolve)$")
    transition_duration_seconds: float = Field(default=0.0, ge=0.0, le=5.0)
    volume: float = Field(default=1.0, ge=0.0, le=2.0)
    fade_in_seconds: float = Field(default=0.0, ge=0.0, le=10.0)
    fade_out_seconds: float = Field(default=0.0, ge=0.0, le=10.0)

    @model_validator(mode="after")
    def _trims_leave_playable_media(self) -> "ClipEditItemIn":
        if self.trim_start_seconds + self.trim_end_seconds >= self.source_duration_seconds:
            raise ValueError(
                "trim_start_seconds + trim_end_seconds must be less than source_duration_seconds."
            )
        return self


class AudioTrackItemIn(BaseModel):
    track_type: str = Field(default="music", pattern=r"^(audio|voice_over|music)$")
    name: str = Field(default="BGM Track")
    asset_id: str | None = None
    volume: float = Field(default=0.8, ge=0.0, le=2.0)
    fade_in_seconds: float = Field(default=0.5, ge=0.0)
    fade_out_seconds: float = Field(default=1.0, ge=0.0)
    muted: bool = False


class TimelineAssembleIn(BaseModel):
    name: str = Field(default="Master Cut v1")
    aspect_ratio: str | None = Field(default=None, pattern=r"^(16:9|9:16|1:1|21:9)$")
    fps: int | None = Field(default=None, ge=12, le=60)
    allow_missing_shots: bool = Field(default=True)
    default_transition: str = Field(default="hard_cut", pattern=r"^(hard_cut|cross_dissolve)$")
    transition_duration_seconds: float = Field(default=0.0, ge=0.0, le=3.0)
    title_card: dict[str, Any] = Field(default_factory=dict)
    subtitle_format: str = Field(default="srt", pattern=r"^(srt|vtt)$")
    subtitle_content: str = Field(default="")
    audio_tracks: list[AudioTrackItemIn] = Field(default_factory=list)
    custom_clips: list[ClipEditItemIn] | None = None

    @field_validator("title_card")
    @classmethod
    def _validate_title_card(cls, value: dict[str, Any]) -> dict[str, Any]:
        # Share validation with the renderer/planner and keep duration values canonical.
        config = timeline_service.normalize_title_card(value)
        if "duration_seconds" in value:
            return {**value, "duration_seconds": config.duration_seconds}
        return value


class ExportLaunchIn(BaseModel):
    sequence_id: str | None = None
    aspect_ratio: str | None = Field(default=None, pattern=r"^(16:9|9:16|1:1|21:9)$")
    fps: int | None = Field(default=None, ge=12, le=60)
    resolution: str | None = Field(default=None, pattern=r"^\d{2,4}x\d{2,4}$")

    @field_validator("resolution")
    @classmethod
    def _validate_resolution(cls, value: str | None) -> str | None:
        if value is None:
            return value
        width, height = (int(part) for part in value.split("x"))
        for dim in (width, height):
            if dim % 2 or not MIN_EXPORT_DIMENSION <= dim <= MAX_EXPORT_DIMENSION:
                raise ValueError(
                    f"resolution dimensions must be even and between {MIN_EXPORT_DIMENSION} "
                    f"and {MAX_EXPORT_DIMENSION}."
                )
        return value


TimelineJsonValue = TypeAliasType(
    "TimelineJsonValue",
    str | int | float | bool | None
    | list["TimelineJsonValue"]
    | dict[str, "TimelineJsonValue"],
)


class TimelineClipOut(BaseModel):
    shot_id: str | None = None
    take_id: str | None = None
    asset_id: str | None = None
    # Extracted opening / closing frame of the clip's take (None when the take is gone or has none).
    first_frame_asset_id: str | None = None
    last_frame_asset_id: str | None = None
    # Measured with FFprobe at assemble time: true/false, or null when unknown (legacy
    # sequence, unreadable source or probe budget exhausted).
    source_has_audio: bool | None = None
    order_index: int
    start_time_seconds: float
    source_duration_seconds: float
    trim_start_seconds: float
    trim_end_seconds: float
    effective_duration_seconds: float
    transition_type: Literal["hard_cut", "cross_dissolve"]
    transition_duration_seconds: float
    volume: float
    fade_in_seconds: float
    fade_out_seconds: float


class TimelineAudioTrackOut(BaseModel):
    track_type: Literal["audio", "voice_over", "music"]
    name: str
    asset_id: str | None = None
    volume: float
    fade_in_seconds: float
    fade_out_seconds: float
    muted: bool


class TimelineWarningOut(BaseModel):
    code: str
    severity: Literal["warning"]
    message: str
    shot_id: str | None = None
    clip_index: int | None = None


class TimelineManifestOut(BaseModel):
    sequence_id: str
    project_id: str
    aspect_ratio: str
    fps: int
    resolution: str
    total_duration_seconds: float
    title_card: dict[str, TimelineJsonValue]
    subtitle_format: Literal["srt", "vtt"]
    has_subtitles: bool
    subtitle_content: str = ""
    video_clips: list[TimelineClipOut]
    audio_tracks: list[TimelineAudioTrackOut]


class TimelineAssembleOut(BaseModel):
    sequence_id: str
    name: str
    aspect_ratio: str
    fps: int
    resolution: str
    total_duration_seconds: float
    clip_count: int
    audio_track_count: int
    has_subtitles: bool
    warnings: list[TimelineWarningOut]
    manifest: TimelineManifestOut


class TimelineSequenceOut(BaseModel):
    sequence_id: str
    name: str
    aspect_ratio: str
    fps: int
    resolution: str
    total_duration_seconds: float
    warnings: list[TimelineWarningOut]
    manifest: TimelineManifestOut


class ExportLaunchOut(BaseModel):
    export_id: str
    sequence_id: str
    state: Literal["queued"]
    aspect_ratio: str
    fps: int
    resolution: str
    unsupported_features: list[str]


class ExportJobStatusOut(BaseModel):
    export_id: str
    sequence_id: str
    state: ExportJobState
    aspect_ratio: str
    fps: int
    resolution: str
    video_codec: str
    audio_codec: str
    unsupported_features: list[str]
    output_asset_id: str | None = None
    download_url: str | None = None
    ffmpeg_args: list[str] | None = None
    ffprobe_verification: dict[str, TimelineJsonValue] | None = None
    message: str | None = None


@router.post("/assemble", response_model=TimelineAssembleOut, status_code=status.HTTP_201_CREATED)
async def assemble_or_update_timeline(
    project_id: str,
    payload: TimelineAssembleIn,
    service: TimelineAssemblyService = Depends(get_timeline_assembly_service),
    actor: str = Depends(verify_single_admin),
) -> TimelineAssembleOut:
    """
    Sắp xếp các Shot Takes lên Timeline, hỗ trợ Trim, Reorder, Cross Dissolve,
    Audio/Music/Voice-over tracks, Subtitle SRT/VTT và Title Card (Mục 3.9 & M6 PRD).
    """
    return await service.assemble(
        project_id,
        payload.model_dump(),
        max_clips=MAX_TIMELINE_CLIPS,
        max_audio_tracks=MAX_TIMELINE_AUDIO_TRACKS,
    )


@router.get("", response_model=TimelineSequenceOut)
async def get_latest_project_timeline(
    project_id: str,
    service: TimelineAssemblyService = Depends(get_timeline_assembly_service),
) -> TimelineSequenceOut:
    return await service.get_latest_sequence(project_id)


@router.post("/exports", response_model=ExportLaunchOut, status_code=status.HTTP_202_ACCEPTED)
async def launch_ffmpeg_export(
    project_id: str,
    payload: ExportLaunchIn,
    request: Request,
    service: TimelineAssemblyService = Depends(get_timeline_assembly_service),
    actor: str = Depends(verify_single_admin),
) -> ExportLaunchOut:
    """
    Validate the timeline, persist a QUEUED export job and hand the render to the
    ARQ worker (process_export_job in workers/queue_worker.py). The FFmpeg render
    no longer runs inside this request; poll GET /exports/{export_id} for the
    result. A failed render is recorded as a FAILED export job by the worker; no
    asset is created for it.
    """
    result = await service.launch_export(
        project_id,
        sequence_id=payload.sequence_id,
        aspect_ratio=payload.aspect_ratio,
        fps=payload.fps,
        resolution=payload.resolution,
        clip_resolver=_resolve_export_clips,
    )
    # On dispatch failure this raises 503; the job stays QUEUED and the worker's
    # recovery cron re-enqueues it once Redis is reachable.
    await schedule_export_job(request, result.job.id)
    return result.as_response()


def _serialize_export_job_status(job: ExportJobRecord) -> dict[str, Any]:
    result: dict[str, Any] = {
        "export_id": job.id,
        "sequence_id": job.sequence_id,
        "state": job.state.value,
        "aspect_ratio": job.aspect_ratio,
        "fps": job.fps,
        "resolution": job.resolution,
        "video_codec": job.video_codec,
        "audio_codec": job.audio_codec,
        "unsupported_features": (job.manifest_snapshot_json or {}).get("unsupported_features", []),
    }
    if job.state == ExportJobState.SUCCEEDED:
        result["output_asset_id"] = job.output_asset_id
        if job.output_asset_id:
            result["download_url"] = f"/api/v1/assets/{job.output_asset_id}/download"
        else:
            result["message"] = "Export is marked succeeded but has no output asset."
        result["ffmpeg_args"] = job.ffmpeg_args_json
        result["ffprobe_verification"] = job.ffprobe_verification_json
    elif job.state == ExportJobState.FAILED:
        result["message"] = job.error_message_redacted or "Export failed."
    elif job.state == ExportJobState.CANCELED:
        result["message"] = job.error_message_redacted or "Export was canceled."
    return result


@router.get("/exports", response_model=list[ExportJobStatusOut], response_model_exclude_unset=True)
async def list_project_export_jobs(
    project_id: str,
    repository: StudioRepository = Depends(get_studio_repository),
    actor: str = Depends(verify_single_admin),
) -> list[ExportJobStatusOut]:
    """List recent export jobs for this project, newest first."""
    proj = await repository.get_project(project_id)
    if not proj:
        raise ApplicationError(404, "Project không tồn tại.")
    jobs = await repository.list_project_export_jobs(project_id)
    return [_serialize_export_job_status(job) for job in jobs]


@router.get("/exports/{export_id}", response_model=ExportJobStatusOut, response_model_exclude_unset=True)
async def get_export_job_status(
    project_id: str,
    export_id: str,
    repository: StudioRepository = Depends(get_studio_repository),
    actor: str = Depends(verify_single_admin),
) -> ExportJobStatusOut:
    """Poll one export job: queued/running until the worker records succeeded/failed."""
    job = await repository.get_export_job(export_id)
    if not job or job.project_id != project_id:
        raise ApplicationError(404, "Không tìm thấy Export Job.")

    return _serialize_export_job_status(job)


@router.post(
    "/exports/{export_id}/cancel",
    response_model=ExportJobStatusOut,
    response_model_exclude_unset=True,
)
async def cancel_export_job(
    project_id: str,
    export_id: str,
    service: ExportJobService = Depends(get_export_job_service),
    actor: str = Depends(verify_single_admin),
) -> ExportJobStatusOut:
    """
    Cancel a queued or running export. 404 for an unknown export or one of another project;
    409 (category export_already_finished) once it succeeded or failed; idempotent (200) for
    an already canceled export. A running render is stopped by the worker within about a
    second; no output asset is ever registered for a canceled export.
    """
    job = await service.cancel_export(project_id, export_id)
    return _serialize_export_job_status(job)
