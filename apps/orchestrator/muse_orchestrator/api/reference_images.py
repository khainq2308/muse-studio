"""Generated reference images: Story Bible references and shot first frames (ADR-020)."""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, status
from pydantic import BaseModel, ConfigDict, Field

from muse_orchestrator.api.arq_dispatch import (
    schedule_frame_qc_batch,
    schedule_reference_image_batch,
    schedule_reference_image_job,
)
from muse_orchestrator.api.dependencies import get_frame_qc_service, get_reference_image_service
from muse_orchestrator.application.frame_qc_service import FrameQcService
from muse_orchestrator.application.reference_image_service import (
    MAX_PROMPT_CHARS,
    ReferenceImageService,
    stale_job_ids,
)
from muse_orchestrator.api.queue import TaskReplyIn
from muse_orchestrator.core.security import verify_single_admin
from muse_orchestrator.services.frame_edit import MAX_INSTRUCTION_CHARS, Region
from muse_orchestrator.services.reference_prompts import MAX_REFERENCE_IMAGES

router = APIRouter(prefix="/api/v1/projects/{project_id}", tags=["Reference Images"])


class ReferenceImageGenerateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_id: str = Field(..., min_length=1, max_length=64)
    # Image model of the connection; the gateway's image model by default.
    model_id: str | None = Field(default=None, min_length=1, max_length=128)
    # Replaces the prompt built from the Story Bible / shot fields.
    prompt: str | None = Field(default=None, min_length=1, max_length=MAX_PROMPT_CHARS)


class BibleReferenceGenerateIn(ReferenceImageGenerateIn):
    # Existing project images sent as references (e.g. a character sheet for a new pose).
    reference_asset_ids: list[str] = Field(default_factory=list, max_length=MAX_REFERENCE_IMAGES)


class CharacterSheetGenerateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_id: str = Field(..., min_length=1, max_length=64)
    model_id: str | None = Field(default=None, min_length=1, max_length=128)
    kind: Literal["canonical", "face_sheet", "turnaround", "prop_sheet"]
    # turnaround: the outfit (default the active one); prop_sheet: the signature prop.
    outfit_id: str | None = Field(default=None, pattern=r"^[a-z0-9_]+$", max_length=64)
    prop_id: str | None = Field(default=None, pattern=r"^[a-z0-9_]+$", max_length=64)
    # face_sheet: the views, named by the anatomical side (D46); default all five.
    panels: list[Literal["front", "left_three_quarter", "right_three_quarter", "left_profile", "right_profile"]] | None = Field(
        default=None, min_length=1, max_length=5
    )
    # canonical: how many candidate designs (spec 6.5: three); one for every other kind.
    count: int = Field(default=1, ge=1, le=3)


class SheetSpecOut(BaseModel):
    kind: Literal["canonical", "face_sheet", "turnaround", "prop_sheet"]
    outfit_id: str | None = None
    prop_id: str | None = None
    panels: list[str] | None = None


class FirstFrameBatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_id: str = Field(..., min_length=1, max_length=64)
    model_id: str | None = Field(default=None, min_length=1, max_length=128)
    # Default: every shot of the project.
    shot_ids: list[str] | None = Field(default=None, max_length=1000)
    # Skip shots that already have a first frame.
    only_missing: bool = True
    # Draw although the script's logic review is missing, out of date or has a blocker.
    skip_logic_review: bool = False


class SkippedShotOut(BaseModel):
    shot_id: str
    reason: Literal["chained", "has_first_frame", "job_running", "shot_state_blocker", "operator_references_exceed_budget", "prompt_too_long"]


class ProviderQuestionOut(BaseModel):
    """What the provider answered instead of an image; the operator can retry with an option."""

    kind: Literal["question", "approval", "stalled"]
    text: str
    options: list[str]


class ReferenceSlotOut(BaseModel):
    asset_id: str
    slot_class: Literal["style", "operator_shot", "character", "scene_master", "set_view", "location", "prop", "group"]
    reason: str
    character: str | None = None


class ReferenceCoverageOut(BaseModel):
    reference: Literal["full_reference", "group_reference", "text_only"]
    reason: str
    planned: Literal["in_frame", "out_of_frame"]


class ReferenceSelectionOut(BaseModel):
    slots: list[ReferenceSlotOut]
    coverage: dict[str, ReferenceCoverageOut]
    warning: str | None = None
    error: str | None = None


class ReferenceImageJobOut(BaseModel):
    id: str
    target_kind: Literal["bible_entry", "shot_first_frame", "set_plan", "set_view"]
    target_id: str
    # The bulk request the job belongs to; null for a single job.
    batch_id: str | None
    # awaiting_input: the image model asked a question and keeps the conversation open for the
    # operator's answer (POST .../reply) or a skip (POST .../cancel).
    state: Literal["queued", "running", "awaiting_input", "succeeded", "failed"]
    connection_id: str
    model_id: str
    aspect_ratio: str
    prompt: str
    reference_asset_ids: list[str]
    # Why each image was sent (slot class, reason) and each cast member's coverage
    # (full_reference, group_reference, text_only); docs/CHARACTER_DNA_SPEC.md 6.4, 6.6. Null on
    # Story Bible reference jobs and on jobs staged before migration 0018.
    reference_selection: ReferenceSelectionOut | None = None
    # The typed character sheet the job draws (its result becomes a candidate reference); null otherwise.
    sheet: SheetSpecOut | None = None
    external_task_id: str | None
    result_asset_id: str | None
    error_message: str | None
    # The provider's question: pending while awaiting_input; on a running job, a first question
    # that was dropped and the request sent again in a new conversation; on a failed job, the
    # last question before it failed (its conversation is gone, only a new job can follow it).
    question: ProviderQuestionOut | None
    # Queued/running but silent for a while: the worker is gone; start a new job.
    stale: bool
    created_at: str
    finished_at: str | None


def _selection_out(record: Any) -> ReferenceSelectionOut | None:
    if not isinstance(record, dict):
        return None
    try:
        return ReferenceSelectionOut.model_validate(record)
    except ValueError:
        return None  # a record this version does not read is shown as none


def _serialize(job: Any, stale: set[str] | frozenset[str] = frozenset()) -> ReferenceImageJobOut:
    return ReferenceImageJobOut(
        id=job.id,
        target_kind=job.target_kind,
        target_id=job.target_id,
        batch_id=job.batch_id,
        state=job.state,
        connection_id=job.connection_id,
        model_id=job.model_id,
        aspect_ratio=job.aspect_ratio,
        prompt=job.prompt,
        reference_asset_ids=list(job.reference_asset_ids or []),
        reference_selection=_selection_out(getattr(job, "reference_selection", None)),
        sheet=SheetSpecOut.model_validate(job.sheet) if isinstance(getattr(job, "sheet", None), dict) else None,
        external_task_id=job.external_task_id,
        result_asset_id=job.result_asset_id,
        error_message=job.error_message_redacted,
        question=ProviderQuestionOut(**job.question_json) if job.question_json else None,
        stale=job.id in stale,
        created_at=job.created_at.isoformat(),
        finished_at=job.finished_at.isoformat() if job.finished_at else None,
    )


@router.post(
    "/story-bible/{code_name}/reference-images",
    response_model=ReferenceImageJobOut,
    status_code=status.HTTP_202_ACCEPTED,
)
async def generate_bible_reference_image(
    project_id: str,
    code_name: str,
    payload: BibleReferenceGenerateIn,
    request: Request,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> ReferenceImageJobOut:
    """Render one reference image of a character, location or prop with the image model.

    On success the image is appended to the entry's ``reference_asset_ids``. Spends one
    image generation on the provider.
    """
    job = await service.create_bible_job(
        project_id,
        code_name,
        connection_id=payload.connection_id,
        model_id=payload.model_id,
        prompt=payload.prompt,
        reference_asset_ids=payload.reference_asset_ids,
    )
    await schedule_reference_image_job(request, job.id)
    return _serialize(job)


@router.post(
    "/story-bible/{code_name}/sheets",
    response_model=list[ReferenceImageJobOut],
    status_code=status.HTTP_202_ACCEPTED,
)
async def generate_character_sheets(
    project_id: str,
    code_name: str,
    payload: CharacterSheetGenerateIn,
    request: Request,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> list[ReferenceImageJobOut]:
    """Draw typed references of a DNA version-2 character (docs/CHARACTER_DNA_SPEC.md 6.2, 6.5): up to
    three canonical candidates, a face sheet, an outfit's turnaround or a signature prop's sheet, from
    approved values only and against the approved canonical image. Each result joins the profile's
    references as a candidate for the operator to approve or reject. Spends one image generation per job.
    """
    jobs = await service.create_sheet_jobs(
        project_id, code_name, kind=payload.kind, connection_id=payload.connection_id, model_id=payload.model_id,
        outfit_id=payload.outfit_id, prop_id=payload.prop_id, panels=payload.panels, count=payload.count,
    )
    for job in jobs:
        await schedule_reference_image_job(request, job.id)
    return [_serialize(job) for job in jobs]


@router.post(
    "/shots/{shot_id}/first-frame-image",
    response_model=ReferenceImageJobOut,
    status_code=status.HTTP_202_ACCEPTED,
)
async def generate_shot_first_frame_image(
    project_id: str,
    shot_id: str,
    payload: ReferenceImageGenerateIn,
    request: Request,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> ReferenceImageJobOut:
    """Render the opening still of a shot from its fields and the Story Bible references.

    On success the image becomes the shot's ``first_frame_asset_id``, so the next video of the
    shot starts from it. Not available for a shot chained to the previous one. Spends one image
    generation on the provider.
    """
    job = await service.create_shot_first_frame_job(
        project_id,
        shot_id,
        connection_id=payload.connection_id,
        model_id=payload.model_id,
        prompt=payload.prompt,
    )
    await schedule_reference_image_job(request, job.id)
    return _serialize(job)


class FrameRegionIn(BaseModel):
    """A rectangle on the frame, as shares of its width and height (0–1)."""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(..., ge=0, le=1)
    y: float = Field(..., ge=0, le=1)
    w: float = Field(..., gt=0.01, le=1)
    h: float = Field(..., gt=0.01, le=1)


class FirstFrameEditIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_id: str = Field(..., min_length=1, max_length=64)
    model_id: str | None = Field(default=None, min_length=1, max_length=128)
    instruction: str = Field(..., min_length=3, max_length=MAX_INSTRUCTION_CHARS,
                             description="The one change to make, e.g. 'close the umbrella in her hand'.")
    region: FrameRegionIn | None = Field(default=None, description="Where the change goes; boxed in red on a copy.")


@router.post(
    "/shots/{shot_id}/first-frame-image/edit",
    response_model=ReferenceImageJobOut,
    status_code=status.HTTP_202_ACCEPTED,
)
async def edit_shot_first_frame_image(
    project_id: str,
    shot_id: str,
    payload: FirstFrameEditIn,
    request: Request,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> ReferenceImageJobOut:
    """Redraw the shot's first frame with one change and keep the rest (muse.ai has no inpainting:
    the current frame is sent as the first reference, a region as a red box on a copy). On success
    the new image becomes the first frame; the old one stays as an asset. Spends one image generation.
    """
    region = payload.region
    job = await service.create_shot_first_frame_edit_job(
        project_id,
        shot_id,
        connection_id=payload.connection_id,
        model_id=payload.model_id,
        instruction=payload.instruction,
        region=Region(region.x, region.y, region.w, region.h) if region else None,
    )
    await schedule_reference_image_job(request, job.id)
    return _serialize(job)


@router.get("/reference-image-jobs/{job_id}", response_model=ReferenceImageJobOut)
async def get_reference_image_job(
    project_id: str,
    job_id: str,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> ReferenceImageJobOut:
    job = await service.get_job(project_id, job_id)
    return _serialize(job, await service.stale_ids_for(project_id, job.target_kind))


@router.post("/reference-image-jobs/{job_id}/reply", response_model=ReferenceImageJobOut)
async def reply_to_reference_image_job(
    project_id: str,
    job_id: str,
    payload: TaskReplyIn,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> ReferenceImageJobOut:
    """Answer the image model's question in its own conversation (``awaiting_input`` jobs).

    409 when the job (or the provider task) is not waiting; 422 for a ``choice`` outside the
    question's options. The job is ``running`` again; the worker keeps polling the same task.
    """
    job = await service.reply_job(project_id, job_id, text=payload.text, choice=payload.choice)
    return _serialize(job)


@router.post("/reference-image-jobs/{job_id}/cancel", response_model=ReferenceImageJobOut)
async def cancel_reference_image_job(
    project_id: str,
    job_id: str,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> ReferenceImageJobOut:
    """Skip an ``awaiting_input`` job: its provider task is cancelled and the worker fails the
    job, then moves on to the next image of its batch. 409 when it is not waiting."""
    job = await service.cancel_waiting_job(project_id, job_id)
    return _serialize(job)


class FirstFrameBatchOut(BaseModel):
    # Null when every shot was skipped.
    batch_id: str | None
    jobs: list[ReferenceImageJobOut]
    skipped: list[SkippedShotOut]


class ReferenceImageJobListOut(BaseModel):
    items: list[ReferenceImageJobOut]


@router.post(
    "/first-frame-images",
    response_model=FirstFrameBatchOut,
    status_code=status.HTTP_202_ACCEPTED,
)
async def generate_first_frame_images(
    project_id: str,
    payload: FirstFrameBatchIn,
    request: Request,
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> FirstFrameBatchOut:
    """Render the first frame of many shots, one image at a time (ADR-020).

    Chained shots, shots that already have a first frame (``only_missing``) and shots with a job
    still running are skipped and listed. At most 100 images per request; each spends
    one image generation on the provider.
    """
    jobs, skipped = await service.create_first_frame_batch(
        project_id,
        connection_id=payload.connection_id,
        model_id=payload.model_id,
        shot_ids=payload.shot_ids,
        only_missing=payload.only_missing,
        skip_logic_review=payload.skip_logic_review,
    )
    await schedule_reference_image_batch(request, [job.id for job in jobs])
    return FirstFrameBatchOut(
        batch_id=jobs[0].batch_id if jobs else None,
        jobs=[_serialize(job) for job in jobs],
        skipped=[SkippedShotOut(**item) for item in skipped],
    )


@router.get("/reference-image-jobs", response_model=ReferenceImageJobListOut)
async def list_reference_image_jobs(
    project_id: str,
    target_kind: Literal["bible_entry", "shot_first_frame", "set_plan", "set_view"] | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    target_id: str | None = Query(default=None, min_length=1, max_length=64,
                                  description="Only the jobs of one shot, entry or camera (e.g. a shot's first-frame history)."),
    service: ReferenceImageService = Depends(get_reference_image_service),
    actor: str = Depends(verify_single_admin),
) -> ReferenceImageJobListOut:
    """The project's reference image jobs, newest first."""
    jobs = await service.list_jobs(project_id, target_kind=target_kind, limit=limit, target_id=target_id)
    if target_id:
        # Staleness is a property of the whole queue of a kind, not of one target's jobs.
        stale: set[str] = set()
        for kind in {job.target_kind for job in jobs}:
            stale |= await service.stale_ids_for(project_id, kind)
        return ReferenceImageJobListOut(items=[_serialize(job, stale) for job in jobs])
    stale = stale_job_ids(jobs) if target_kind else set()
    if not target_kind:
        for kind in {job.target_kind for job in jobs}:
            stale |= stale_job_ids(job for job in jobs if job.target_kind == kind)
    return ReferenceImageJobListOut(items=[_serialize(job, stale) for job in jobs])


class FirstFrameQcIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_id: str = Field(..., min_length=1, max_length=64)
    # Vision-capable chat model of the connection; the gateway's chat model by default.
    model_id: str | None = Field(default=None, min_length=1, max_length=128)
    # Default: every shot of the project that has a first frame.
    shot_ids: list[str] | None = Field(default=None, max_length=1000)
    # Skip shots whose current first frame was already checked.
    only_unchecked: bool = True


class QcSkippedShotOut(BaseModel):
    shot_id: str
    reason: Literal["no_first_frame", "check_in_progress", "already_checked", "not_found"]


class FirstFrameQcOut(BaseModel):
    queued: list[str]
    skipped: list[QcSkippedShotOut]


@router.post(
    "/first-frame-qc",
    response_model=FirstFrameQcOut,
    status_code=status.HTTP_202_ACCEPTED,
)
async def check_first_frames(
    project_id: str,
    payload: FirstFrameQcIn,
    request: Request,
    service: FrameQcService = Depends(get_frame_qc_service),
    actor: str = Depends(verify_single_admin),
) -> FirstFrameQcOut:
    """Check shot first frames against the Story Bible with the vision chat model, one at a time.

    Each shot's ``first_frame_qc`` becomes queued, then done (verdict pass/review, per-character
    result, issues) or failed. Shots without a first frame, with a check in progress, or already
    checked (``only_unchecked``) are skipped and listed. At most 100 per request; each
    check is one chat turn on the provider and spends no image or video generation.
    """
    queued, skipped = await service.stage(
        project_id,
        connection_id=payload.connection_id,
        model_id=payload.model_id,
        shot_ids=payload.shot_ids,
        only_unchecked=payload.only_unchecked,
    )
    await schedule_frame_qc_batch(request, project_id, queued)
    return FirstFrameQcOut(queued=queued, skipped=[QcSkippedShotOut(**item) for item in skipped])
