from __future__ import annotations
from datetime import datetime
from typing import Any, Literal
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field, model_validator
from muse_orchestrator.api.dependencies import get_clip_check_service, get_queue_task_service, get_studio_repository
from muse_orchestrator.application.queue_service import InputNotPendingError, QueueTaskService
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.api.arq_dispatch import schedule_clip_check, schedule_generation_task
from muse_orchestrator.application.clip_check_service import ClipCheckService
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import MOCK_PROVIDER_DISABLED_CATEGORY
from muse_orchestrator.core.security import verify_single_admin
from muse_orchestrator.models.domain import (
    GenerationTaskRecord,
    QueueTaskState,
    ShotTakeRecord,
)
from muse_orchestrator.providers.base import (
    ANSWER_CHOICE_MAX_CHARS,
    ANSWER_TEXT_MAX_CHARS,
    QUESTION_KINDS,
)
from muse_orchestrator.services.generation_guards import GenerationGuardError
from muse_orchestrator.services.generation_queue import GenerationQueueService, IdempotencyKeyConflictError
from muse_orchestrator.services.seam_check import seam_verdict

router = APIRouter(prefix="/api/v1/queue", tags=["M4 Generation Queue & Takes"])


class EnqueueTaskIn(BaseModel):
    shot_id: str
    connection_id: str
    task_type: Literal["image", "video"] = "video"
    # Omit only for a mock connection (its default mock model); real providers need a model.
    model_id: str | None = Field(default=None, min_length=1, max_length=128)
    priority: int = Field(default=10, ge=1, le=100)
    idempotency_key: str | None = Field(default=None, max_length=128)
    force_retry: bool = False
    max_polls: int = Field(default=60, ge=1, le=500)


class PendingInputOut(BaseModel):
    """Question the provider asked the operator while the task is AWAITING_INPUT."""

    kind: Literal["question", "approval", "stalled"]
    text: str
    options: list[str]
    asked_at: float | None


class TaskReplyIn(BaseModel):
    """Operator answer: exactly one of free ``text`` or one of the offered ``choice`` options."""

    text: str | None = Field(default=None, min_length=1, max_length=ANSWER_TEXT_MAX_CHARS)
    choice: str | None = Field(default=None, min_length=1, max_length=ANSWER_CHOICE_MAX_CHARS)

    @model_validator(mode="after")
    def _exactly_one(self) -> "TaskReplyIn":
        if (self.text is None) == (self.choice is None):
            raise ValueError("Provide exactly one of 'text' or 'choice'.")
        return self


class QueueTaskOut(BaseModel):
    """Stable response contract for queue tasks; never expose internal prompt snapshots."""

    id: str
    project_id: str
    scene_id: str | None
    shot_id: str
    connection_id: str
    task_type: Literal["image", "video"]
    model_id: str
    idempotency_key: str
    priority: int
    state: QueueTaskState
    external_task_id: str | None
    account_used: str | None
    attempt_count: int
    max_attempts: int
    poll_count: int
    max_polls: int
    next_poll_delay_seconds: float
    error_category: str | None
    retryable: bool
    error_message_redacted: str | None
    result_asset_id: str | None
    take_id: str | None
    history_log: list[str]
    pending_input: PendingInputOut | None = None


class EnqueuedQueueTaskOut(QueueTaskOut):
    created_new: bool


class QueueTaskSummaryOut(BaseModel):
    """Project-wide totals, independent of the state filter and page being viewed."""

    total_tasks: int
    active_tasks: int
    failed_tasks: int
    # Tasks waiting for an operator answer (a subset of active_tasks).
    awaiting_input_tasks: int


class QueueTaskPageOut(BaseModel):
    items: list[QueueTaskOut]
    total: int
    limit: int
    offset: int
    has_more: bool
    summary: QueueTaskSummaryOut


class ClipCheckSampleOut(BaseModel):
    time: float = Field(description="Seconds into the take.")
    verdict: Literal["pass", "review"]
    issues: list[str] = Field(default_factory=list)


class ClipCheckOut(BaseModel):
    """Check of frames sampled inside the take against the cast's references (advisory)."""

    state: Literal["queued", "running", "done", "failed"]
    method: Literal["reference", "rules"] | None = Field(
        default=None,
        description="rules: the approved DNA rules (docs/CHARACTER_DNA_SPEC.md 9.6); reference: three sampled "
        "frames compared with the cast's reference images.",
    )
    verdict: Literal["pass", "review"] | None = Field(default=None, description="The worst sample's verdict.")
    issues: list[str] = Field(default_factory=list)
    worst_time: float | None = None
    coverage: str | None = None
    samples: list[ClipCheckSampleOut] = Field(default_factory=list)
    model_id: str | None = None
    checked_at: str | None = None
    error: str | None = None


class ClipCheckIn(BaseModel):
    connection_id: str = Field(min_length=1, max_length=64)
    model_id: str | None = Field(default=None, min_length=1, max_length=128)


class ShotTakeOut(BaseModel):
    id: str
    shot_id: str
    take_number: int
    task_id: str
    asset_id: str
    model_id: str
    prompt_hash: str
    account_used: str | None
    first_frame_asset_id: str | None
    last_frame_asset_id: str | None
    continuity_flagged: bool
    director_notes: str
    is_selected: bool
    created_at: datetime
    seam_similarity: float | None = Field(
        description="How closely frame 0 matches the still the video was conditioned on (0..1); null when "
        "the take had no first frame, is a mock take, or was not measured."
    )
    seam_verdict: Literal["match", "review", "drift"] | None = Field(
        description="match: the take starts from its first frame; drift: it most likely does not; "
        "review: in between. Null when not measured."
    )
    seam_reference_asset_id: str | None = Field(description="The conditioning still the seam was measured against.")
    clip_check: ClipCheckOut | None = Field(
        default=None, description="Check of frames inside the take (POST …/clip-check); null when never run."
    )


class ShotTakeSelectionOut(BaseModel):
    shot_id: str
    selected_take_id: str
    last_frame_asset_id: str | None
    propagated_downstream_shots: list[str]


def _pending_input(t: GenerationTaskRecord) -> dict[str, Any] | None:
    """The stored question, only while the task actually waits for it."""
    pending = t.pending_input_json
    if t.state != QueueTaskState.AWAITING_INPUT or not isinstance(pending, dict):
        return None
    kind = pending.get("kind")
    asked_at = pending.get("asked_at")
    return {
        "kind": kind if kind in QUESTION_KINDS else "question",
        "text": str(pending.get("text") or ""),
        "options": [str(option) for option in pending.get("options") or []],
        "asked_at": float(asked_at) if isinstance(asked_at, (int, float)) and not isinstance(asked_at, bool) else None,
    }


def _serialize_task(t: GenerationTaskRecord) -> dict[str, Any]:
    return {
        "id": t.id,
        "project_id": t.project_id,
        "scene_id": t.scene_id,
        "shot_id": t.shot_id,
        "connection_id": t.connection_id,
        "task_type": t.task_type,
        "model_id": t.model_id,
        "idempotency_key": t.idempotency_key,
        "priority": t.priority,
        "state": t.state.value,
        "external_task_id": t.external_task_id,
        "account_used": t.account_used,
        "attempt_count": t.attempt_count,
        "max_attempts": t.max_attempts,
        "poll_count": t.poll_count,
        "max_polls": t.max_polls,
        "next_poll_delay_seconds": t.next_poll_delay_seconds,
        "error_category": t.error_category,
        "retryable": t.retryable,
        "error_message_redacted": t.error_message_redacted,
        "result_asset_id": t.result_asset_id,
        "take_id": t.take_id,
        "history_log": t.history_log,
        "pending_input": _pending_input(t),
    }


@router.post("/tasks", response_model=EnqueuedQueueTaskOut, status_code=status.HTTP_201_CREATED)
async def enqueue_generation_task(
    payload: EnqueueTaskIn,
    request: Request,
    repository: StudioRepository = Depends(get_studio_repository),
    actor: str = Depends(verify_single_admin),
) -> EnqueuedQueueTaskOut:
    shot = await repository.get_shot(payload.shot_id)
    if not shot:
        raise HTTPException(status_code=404, detail="Shot không tồn tại.")

    conn = await repository.get_connection(payload.connection_id)
    if not conn or not conn.enabled:
        raise HTTPException(status_code=400, detail="Connection không tồn tại hoặc đang bị vô hiệu hoá.")

    try:
        task, created = await GenerationQueueService.enqueue_shot_generation(
            db=repository.session,
            shot=shot,
            conn=conn,
            task_type=payload.task_type,
            model_id=payload.model_id,
            priority=payload.priority,
            idempotency_key=payload.idempotency_key,
            force_retry=payload.force_retry,
        )
    except IdempotencyKeyConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except GenerationGuardError as exc:
        if exc.code == MOCK_PROVIDER_DISABLED_CATEGORY:
            raise ApplicationError(
                422, str(exc), category=MOCK_PROVIDER_DISABLED_CATEGORY, retryable=False
            ) from exc
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if created and payload.max_polls != 60:
        task.max_polls = payload.max_polls
        await repository.save_queue_task(task, refresh=True)

    await schedule_generation_task(request, task)

    out = _serialize_task(task)
    out["created_new"] = created
    return out


@router.get("/tasks", response_model=QueueTaskPageOut)
async def list_queue_tasks(
    project_id: str | None = None,
    connection_id: str | None = None,
    state: QueueTaskState | None = None,
    model_id: str | None = None,
    account_used: str | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    repository: StudioRepository = Depends(get_studio_repository),
    actor: str = Depends(verify_single_admin),
) -> QueueTaskPageOut:
    rows = await repository.list_queue_tasks(
        project_id=project_id,
        connection_id=connection_id,
        state=state,
        model_id=model_id,
        account_used=account_used,
        limit=limit,
        offset=offset,
    )
    total = await repository.count_queue_tasks(
        project_id=project_id,
        connection_id=connection_id,
        state=state,
        model_id=model_id,
        account_used=account_used,
    )
    summary = await repository.summarize_queue_tasks(project_id=project_id)
    return {
        "items": [_serialize_task(row) for row in rows],
        "total": total,
        "limit": limit,
        "offset": offset,
        "has_more": offset + len(rows) < total,
        "summary": summary,
    }


@router.post("/tasks/{task_id}/step", response_model=QueueTaskOut)
async def step_generation_task(
    task_id: str,
    request: Request,
    repository: StudioRepository = Depends(get_studio_repository),
    actor: str = Depends(verify_single_admin),
) -> QueueTaskOut:
    try:
        task = await GenerationQueueService.step_task(repository.session, task_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    await schedule_generation_task(request, task)
    return _serialize_task(task)


@router.post("/tasks/{task_id}/pause", response_model=QueueTaskOut)
async def pause_task(
    task_id: str,
    service: QueueTaskService = Depends(get_queue_task_service),
    actor: str = Depends(verify_single_admin),
) -> QueueTaskOut:
    return _serialize_task(await service.pause_task(task_id))


@router.post("/tasks/{task_id}/resume", response_model=QueueTaskOut)
async def resume_task(
    task_id: str,
    request: Request,
    service: QueueTaskService = Depends(get_queue_task_service),
    actor: str = Depends(verify_single_admin),
) -> QueueTaskOut:
    task = await service.resume_task(task_id)
    await schedule_generation_task(request, task)
    return _serialize_task(task)


@router.post("/tasks/{task_id}/cancel", response_model=QueueTaskOut)
async def cancel_task(
    task_id: str,
    service: QueueTaskService = Depends(get_queue_task_service),
    actor: str = Depends(verify_single_admin),
) -> QueueTaskOut:
    # Allowed for QUEUED/RUNNING/PAUSED/AWAITING_INPUT; terminal states return 409.
    task = await service.cancel_task(task_id)
    return _serialize_task(task)


@router.post("/tasks/{task_id}/reply", response_model=QueueTaskOut)
async def reply_to_task(
    task_id: str,
    payload: TaskReplyIn,
    request: Request,
    service: QueueTaskService = Depends(get_queue_task_service),
    actor: str = Depends(verify_single_admin),
) -> QueueTaskOut:
    """Answer the question the provider asked for an AWAITING_INPUT task.

    404 unknown task; 409 when the task (or the provider job) is not waiting for input;
    422 for a malformed answer or a ``choice`` outside the pending options; provider
    failures use the shared error envelope. On success the task is RUNNING again and its
    next step is scheduled immediately.
    """
    try:
        task = await service.reply_to_task(task_id, text=payload.text, choice=payload.choice)
    except InputNotPendingError as exc:
        if exc.task is not None:
            # The local state was refreshed from the provider; keep its step chain alive.
            await schedule_generation_task(request, exc.task)
        raise
    await schedule_generation_task(request, task)
    return _serialize_task(task)


@router.get("/shots/{shot_id}/takes", response_model=list[ShotTakeOut])
async def list_shot_takes(
    shot_id: str,
    repository: StudioRepository = Depends(get_studio_repository),
    actor: str = Depends(verify_single_admin),
) -> list[ShotTakeOut]:
    if not await repository.get_shot(shot_id):
        raise HTTPException(status_code=404, detail="Shot không tồn tại.")
    rows = await repository.list_shot_takes(shot_id)
    return [_serialize_take(t) for t in rows]


def _serialize_take(t: ShotTakeRecord) -> dict[str, Any]:
    return {
        "id": t.id,
        "shot_id": t.shot_id,
        "take_number": t.take_number,
        "task_id": t.task_id,
        "asset_id": t.asset_id,
        "model_id": t.model_id,
        "prompt_hash": t.prompt_hash,
        "account_used": t.account_used,
        "first_frame_asset_id": t.first_frame_asset_id,
        "last_frame_asset_id": t.last_frame_asset_id,
        "continuity_flagged": t.continuity_flagged,
        "director_notes": t.director_notes,
        "is_selected": t.is_selected,
        "created_at": t.created_at,
        "seam_similarity": t.seam_similarity,
        "seam_verdict": seam_verdict(t.seam_similarity),
        "seam_reference_asset_id": t.seam_reference_asset_id,
        "clip_check": _clip_check_out(t.clip_check),
    }


def _clip_check_out(check: Any) -> dict[str, Any] | None:
    """The stored check in the response shape; unknown or malformed rows read as absent."""
    if not isinstance(check, dict) or check.get("state") not in ("queued", "running", "done", "failed"):
        return None
    samples = [
        {"time": float(s.get("time") or 0.0), "verdict": s.get("verdict") if s.get("verdict") in ("pass", "review") else "review",
         "issues": [str(i) for i in s.get("issues") or []]}
        for s in check.get("samples") or [] if isinstance(s, dict)
    ]
    return {
        "state": check["state"],
        "method": check.get("method") if check.get("method") in ("reference", "rules") else None,
        "verdict": check.get("verdict") if check.get("verdict") in ("pass", "review") else None,
        "issues": [str(i) for i in check.get("issues") or []],
        "worst_time": check.get("worst_time"),
        "coverage": check.get("coverage"),
        "samples": samples,
        "model_id": check.get("model_id"),
        "checked_at": check.get("checked_at"),
        "error": check.get("error"),
    }


@router.post("/shots/{shot_id}/takes/{take_id}/seam-check", response_model=ShotTakeOut)
async def check_shot_take_seam(
    shot_id: str,
    take_id: str,
    service: QueueTaskService = Depends(get_queue_task_service),
    actor: str = Depends(verify_single_admin),
) -> ShotTakeOut:
    """Measure (again) whether a take starts from the still it was conditioned on.

    Local FFmpeg comparison, no provider call or quota. 404 when the take is not a take of this
    shot; 409 when the take was rendered without a first frame.
    """
    return _serialize_take(await service.check_take_seam(shot_id, take_id))


@router.post(
    "/shots/{shot_id}/takes/{take_id}/clip-check",
    response_model=ShotTakeOut,
    status_code=status.HTTP_202_ACCEPTED,
)
async def check_shot_take_clip(
    shot_id: str,
    take_id: str,
    payload: ClipCheckIn,
    request: Request,
    service: ClipCheckService = Depends(get_clip_check_service),
    actor: str = Depends(verify_single_admin),
) -> ShotTakeOut:
    """Check frames sampled inside a take against the cast's reference images (advisory).

    Three frames (10%, 50%, 90% of the clip) each go to the vision chat model with the cast's
    reference images; with approved DNA rules the rules check (spec 9.6) runs instead. The result is
    stored on the take as ``clip_check``; its verdict is the worst sample. Chat turns only, no image or
    video generation. 404 for a take of another shot, 409 while a check of the take runs, 422 for a
    connection that is not an enabled muse2api one.
    """
    take = await service.stage(shot_id, take_id, connection_id=payload.connection_id, model_id=payload.model_id)
    if not await schedule_clip_check(request, take_id):
        take = await service.release_unscheduled(take_id) or take
    return _serialize_take(take)


@router.post("/shots/{shot_id}/takes/{take_id}/select", response_model=ShotTakeSelectionOut)
async def select_shot_take(
    shot_id: str,
    take_id: str,
    service: QueueTaskService = Depends(get_queue_task_service),
    actor: str = Depends(verify_single_admin),
) -> ShotTakeSelectionOut:
    """Select a take. The take must belong to this shot and to the shot's project (404)."""
    shot, unlocked = await service.select_shot_take(shot_id, take_id)
    return {
        "shot_id": shot_id,
        "selected_take_id": take_id,
        "last_frame_asset_id": shot.last_frame_asset_id,
        "propagated_downstream_shots": unlocked,
    }
