from __future__ import annotations

import logging

from fastapi import HTTPException, Request, status

from muse_orchestrator.models.domain import (
    SCHEDULABLE_GENERATION_TASK_STATES,
    GenerationTaskRecord,
    QueueTaskState,
)
from muse_orchestrator.services.arq_dispatch import (
    enqueue_clip_check,
    enqueue_logic_review,
    enqueue_export_job,
    enqueue_generation_step,
    enqueue_normalization_job,
    enqueue_frame_qc_batch,
    enqueue_reference_image_batch,
    enqueue_reference_image_job,
)
from muse_orchestrator.services.workflow_dispatch import WorkflowDispatcher

logger = logging.getLogger(__name__)


async def schedule_generation_task(request: Request, task: GenerationTaskRecord) -> None:
    """Publish an already-persisted task; expose a safe 503 if Redis cannot schedule it."""
    if task.state not in SCHEDULABLE_GENERATION_TASK_STATES:
        return

    redis = getattr(request.app.state, "arq_pool", None)
    if redis is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "queue_dispatch_unavailable",
                "task_id": task.id,
                "message": "Task is saved, but the ARQ scheduler is not initialized. Background recovery will retry after Redis is reachable; do not create a new generation just to reschedule.",
            },
        )

    try:
        await enqueue_generation_step(
            redis,
            task,
            immediate=(task.state == QueueTaskState.QUEUED and not task.external_task_id),
        )
    except Exception as exc:
        logger.error(
            "Could not schedule generation task %s in ARQ (error type %s)",
            task.id,
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "queue_dispatch_unavailable",
                "task_id": task.id,
                "message": "Task is saved, but Redis scheduling failed. Background recovery will retry after Redis is reachable; do not create a new generation just to reschedule.",
            },
        ) from exc


async def schedule_generation_tasks(request: Request, tasks: list[GenerationTaskRecord]) -> None:
    """Publish several persisted tasks; try all of them before reporting one safe 503.

    Call only after every database change of the request is committed, so a Redis outage
    never leaves the work half done: unscheduled tasks stay persisted and the worker's
    recovery cron re-enqueues them.
    """
    unscheduled: list[str] = []
    for task in tasks:
        try:
            await schedule_generation_task(request, task)
        except HTTPException as exc:
            if exc.status_code != status.HTTP_503_SERVICE_UNAVAILABLE:
                raise
            unscheduled.append(task.id)
    if unscheduled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "queue_dispatch_unavailable",
                "task_ids": unscheduled,
                "message": "Tasks are saved, but Redis scheduling failed. Background recovery will retry after Redis is reachable; do not repeat the request just to reschedule.",
            },
        )


async def schedule_export_job(request: Request, export_id: str) -> None:
    """Publish an already-persisted QUEUED export job; expose a safe 503 if Redis cannot schedule it.

    The job row stays QUEUED on failure and the worker's recovery cron re-enqueues it
    once Redis is reachable again, so a 503 here never loses the export.
    """
    redis = getattr(request.app.state, "arq_pool", None)
    if redis is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "queue_dispatch_unavailable",
                "export_id": export_id,
                "message": "Export is saved as QUEUED, but the ARQ scheduler is not initialized. Background recovery will retry after Redis is reachable; do not create a new export just to reschedule.",
            },
        )

    try:
        await enqueue_export_job(redis, export_id)
    except Exception as exc:
        logger.error(
            "Could not schedule export job %s in ARQ (error type %s)",
            export_id,
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "queue_dispatch_unavailable",
                "export_id": export_id,
                "message": "Export is saved as QUEUED, but Redis scheduling failed. Background recovery will retry after Redis is reachable; do not create a new export just to reschedule.",
            },
        ) from exc


def get_workflow_dispatcher(request: Request) -> WorkflowDispatcher:
    """Best-effort scheduler for workflow runs (persisted work is recovered by the worker crons)."""
    return WorkflowDispatcher(getattr(request.app.state, "arq_pool", None))


async def schedule_normalization_job(request: Request, job_id: str) -> None:
    """Publish a persisted QUEUED normalization job; a safe 503 if Redis cannot schedule it."""
    redis = getattr(request.app.state, "arq_pool", None)
    try:
        if redis is None:
            raise RuntimeError("ARQ pool not initialized")
        await enqueue_normalization_job(redis, job_id)
    except Exception as exc:
        logger.error("Could not schedule script normalization %s (error type %s)", job_id, type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "queue_dispatch_unavailable",
                "job_id": job_id,
                "message": "The normalization is saved but could not be scheduled; start it again once the queue is reachable.",
            },
        ) from exc


async def schedule_reference_image_job(request: Request, job_id: str) -> None:
    """Publish a persisted QUEUED reference image job; a safe 503 if Redis cannot schedule it."""
    redis = getattr(request.app.state, "arq_pool", None)
    try:
        if redis is None:
            raise RuntimeError("ARQ pool not initialized")
        await enqueue_reference_image_job(redis, job_id)
    except Exception as exc:
        logger.error("Could not schedule reference image job %s (error type %s)", job_id, type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "queue_dispatch_unavailable",
                "job_id": job_id,
                "message": "The image job is saved but could not be scheduled; start it again once the queue is reachable.",
            },
        ) from exc


async def schedule_reference_image_batch(request: Request, job_ids: list[str]) -> None:
    """Publish a persisted batch of QUEUED reference image jobs as one sequential worker job."""
    if not job_ids:
        return
    redis = getattr(request.app.state, "arq_pool", None)
    try:
        if redis is None:
            raise RuntimeError("ARQ pool not initialized")
        await enqueue_reference_image_batch(redis, job_ids)
    except Exception as exc:
        logger.error("Could not schedule a reference image batch of %d (error type %s)", len(job_ids), type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "queue_dispatch_unavailable",
                "job_ids": job_ids,
                "message": "The image jobs are saved but could not be scheduled; they will show as stale. Start them again once the queue is reachable.",
            },
        ) from exc


async def schedule_logic_review(request: Request, project_id: str) -> bool:
    """Publish a queued script logic review; False when the queue is unreachable."""
    redis = getattr(request.app.state, "arq_pool", None)
    try:
        if redis is None:
            raise RuntimeError("ARQ pool not initialized")
        return await enqueue_logic_review(redis, project_id)
    except Exception as exc:  # noqa: BLE001 - reported to the operator through the review's state
        logger.error("Could not schedule a logic review (error type %s)", type(exc).__name__)
        return False


async def schedule_clip_check(request: Request, take_id: str) -> bool:
    """Publish a queued clip check; False when the queue is unreachable (the caller marks it failed)."""
    redis = getattr(request.app.state, "arq_pool", None)
    try:
        if redis is None:
            raise RuntimeError("ARQ pool not initialized")
        return await enqueue_clip_check(redis, take_id)
    except Exception as exc:  # noqa: BLE001 - reported to the operator through the take's state
        logger.error("Could not schedule a clip check (error type %s)", type(exc).__name__)
        return False


async def schedule_frame_qc_batch(request: Request, project_id: str, shot_ids: list[str]) -> None:
    """Publish the queued first-frame checks as one sequential worker job."""
    if not shot_ids:
        return
    redis = getattr(request.app.state, "arq_pool", None)
    try:
        if redis is None:
            raise RuntimeError("ARQ pool not initialized")
        await enqueue_frame_qc_batch(redis, project_id, shot_ids)
    except Exception as exc:
        logger.error("Could not schedule a first-frame QC batch of %d (error type %s)", len(shot_ids), type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "queue_dispatch_unavailable",
                "shot_ids": shot_ids,
                "message": "The checks are saved but could not be scheduled; start them again once the queue is reachable.",
            },
        ) from exc
