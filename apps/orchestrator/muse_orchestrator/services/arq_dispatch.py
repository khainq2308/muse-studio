from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from muse_orchestrator.models.domain import (
    SCHEDULABLE_GENERATION_TASK_STATES,
    GenerationTaskRecord,
)


def generation_step_token(task: GenerationTaskRecord) -> str:
    """Schedule token of the task's current persisted version.

    Every committed step changes ``updated_at``. A step job carries the token of the row
    version it was scheduled for; when the row has moved on (another job, a manual
    tick/step or a resume stepped/scheduled it) the job is stale and exits without
    stepping or scheduling. That keeps exactly one live step chain per task even when
    HTTP tick/step and the recovery cron also schedule jobs.

    Normalised to integer UTC microseconds so tz-aware Python values and naive SQLite
    values of the same instant produce the same token.
    """
    stamp = task.updated_at or task.created_at
    if stamp is None:
        return "unknown"
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    delta = stamp.astimezone(timezone.utc) - datetime(1970, 1, 1, tzinfo=timezone.utc)
    return str((delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds)


def generation_step_job_id(task: GenerationTaskRecord) -> str:
    """Stable ID for one persisted queue state, allowing idempotent re-scheduling.

    Every step that wants a follow-up job must change the row (``updated_at``), otherwise
    the follow-up would reuse the ID of the job that is still running and ARQ would drop
    it. The worker registers the step function with ``keep_result=0`` so a finished job's
    ID is released immediately for recovery re-enqueueing.
    """
    return (
        f"generation-step:{task.id}:{task.state.value}:{task.poll_count}:"
        f"{generation_step_token(task)}"
    )


async def enqueue_generation_step(
    redis: Any,
    task: GenerationTaskRecord,
    *,
    immediate: bool = False,
) -> bool:
    """Schedule one active task; duplicate calls for the same DB state are deduplicated.

    API-created tasks can opt into an immediate first dispatch. Worker/recovery callers
    preserve the task's persisted backoff or lease wait to avoid a tight retry loop.
    The job carries ``schedule_token`` so a superseded job exits without forking a chain.
    """
    if task.state not in SCHEDULABLE_GENERATION_TASK_STATES:
        return False

    delay = 0.0 if immediate else max(0.0, float(task.next_poll_delay_seconds))
    job = await redis.enqueue_job(
        "process_generation_task_step",
        task.id,
        schedule_token=generation_step_token(task),
        _job_id=generation_step_job_id(task),
        _defer_by=delay,
    )
    return job is not None


def export_job_id(export_id: str) -> str:
    """Stable ARQ job ID for one export; re-enqueueing the same export dedupes."""
    return f"export-job:{export_id}"


async def enqueue_export_job(redis: Any, export_id: str) -> bool:
    """Schedule the FFmpeg export worker for a persisted QUEUED export job."""
    job = await redis.enqueue_job(
        "process_export_job",
        export_id,
        _job_id=export_job_id(export_id),
    )
    return job is not None


def normalization_job_id(job_id: str) -> str:
    """Stable ARQ job ID for one script normalization; re-enqueueing dedupes."""
    return f"script-normalize:{job_id}"


async def enqueue_normalization_job(redis: Any, job_id: str) -> bool:
    """Schedule the chat-model normalizer for a persisted QUEUED normalization job."""
    job = await redis.enqueue_job("normalize_script_job", job_id, _job_id=normalization_job_id(job_id))
    return job is not None


def reference_image_job_id(job_id: str) -> str:
    """Stable ARQ job ID for one reference image job; re-enqueueing dedupes."""
    return f"reference-image:{job_id}"


async def enqueue_reference_image_job(redis: Any, job_id: str) -> bool:
    """Schedule the image model for a persisted QUEUED reference image job."""
    job = await redis.enqueue_job("reference_image_job", job_id, _job_id=reference_image_job_id(job_id))
    return job is not None


async def enqueue_reference_image_batch(redis: Any, job_ids: list[str]) -> bool:
    """Schedule one worker job that renders the batch's images one after another."""
    job = await redis.enqueue_job(
        "reference_image_batch_job", job_ids, _job_id=f"reference-image-batch:{job_ids[0]}"
    )
    return job is not None


async def enqueue_logic_review(redis: Any, project_id: str) -> bool:
    """Schedule the chat-model review of a project's script (a fresh job id per request)."""
    job = await redis.enqueue_job("logic_review_job", project_id, _job_id=f"logic-review:{project_id}:{uuid.uuid4().hex}")
    return job is not None


async def enqueue_clip_check(redis: Any, take_id: str) -> bool:
    """Schedule the check of frames sampled inside one take (a fresh job id per request)."""
    job = await redis.enqueue_job("clip_check_job", take_id, _job_id=f"clip-check:{take_id}:{uuid.uuid4().hex}")
    return job is not None


async def enqueue_frame_qc_batch(redis: Any, project_id: str, shot_ids: list[str]) -> bool:
    """Schedule one worker job that checks the shots' first frames one after another.

    Every request gets its own job id: an id built from the shots alone matched the finished job
    of an earlier check of the same shots, ARQ dropped the new job as a duplicate, and the shots
    stayed queued.
    """
    job = await redis.enqueue_job(
        "frame_qc_batch_job", project_id, shot_ids, _job_id=f"frame-qc:{project_id}:{uuid.uuid4().hex}"
    )
    return job is not None
