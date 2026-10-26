"""Publish workflow work (generation steps, exports, run advancement) to ARQ.

Rows are always persisted before anything is scheduled, so a Redis failure never loses
work: generation tasks, export jobs and RUNNING workflow runs are re-scheduled by the
worker's recovery crons. This dispatcher therefore logs and reports failures instead of
raising; the caller records how many items wait for recovery.
"""

from __future__ import annotations

import logging
from typing import Any

from muse_orchestrator.models.domain import GenerationTaskRecord, QueueTaskState
from muse_orchestrator.services.arq_dispatch import enqueue_export_job, enqueue_generation_step

logger = logging.getLogger(__name__)

ADVANCE_WORKFLOW_RUN_JOB = "advance_workflow_run"
# Deferred advancement backoff while a node waits for tasks/exports: 5 s doubling to 30 s.
ADVANCE_MIN_DELAY_SECONDS = 5.0
ADVANCE_MAX_DELAY_SECONDS = 30.0


def advance_delay_seconds(poll_count: int) -> float:
    return min(ADVANCE_MAX_DELAY_SECONDS, ADVANCE_MIN_DELAY_SECONDS * (2 ** max(0, min(poll_count, 6))))


def advance_job_id(run_id: str, poll_count: int) -> str:
    """Stable ARQ job id per (run, poll count): recovery re-enqueues dedupe against it."""
    return f"workflow-advance:{run_id}:{poll_count}"


async def enqueue_workflow_advance(
    redis: Any, run_id: str, poll_count: int, *, delay_seconds: float
) -> bool:
    job = await redis.enqueue_job(
        ADVANCE_WORKFLOW_RUN_JOB,
        run_id,
        _job_id=advance_job_id(run_id, poll_count),
        _defer_by=max(0.0, delay_seconds),
    )
    return job is not None


class WorkflowDispatcher:
    """Best-effort scheduler over an ARQ pool (``None`` when Redis is not configured)."""

    def __init__(self, redis: Any | None) -> None:
        self.redis = redis

    async def schedule_generation_tasks(self, tasks: list[GenerationTaskRecord]) -> int:
        """Returns how many tasks could not be scheduled (left to the recovery cron)."""
        unscheduled = 0
        for task in tasks:
            if self.redis is None:
                unscheduled += 1
                continue
            try:
                await enqueue_generation_step(
                    self.redis,
                    task,
                    immediate=(task.state == QueueTaskState.QUEUED and not task.external_task_id),
                )
            except Exception as exc:  # noqa: BLE001 - recovery cron re-schedules persisted tasks
                unscheduled += 1
                logger.error(
                    "Could not schedule generation task %s (error type %s)", task.id, type(exc).__name__
                )
        return unscheduled

    async def schedule_export(self, export_id: str) -> bool:
        if self.redis is None:
            return False
        try:
            await enqueue_export_job(self.redis, export_id)
        except Exception as exc:  # noqa: BLE001 - recovery cron re-enqueues QUEUED exports
            logger.error("Could not schedule export %s (error type %s)", export_id, type(exc).__name__)
            return False
        return True

    async def schedule_advance(self, run_id: str, poll_count: int, delay_seconds: float) -> bool:
        if self.redis is None:
            return False
        try:
            await enqueue_workflow_advance(self.redis, run_id, poll_count, delay_seconds=delay_seconds)
        except Exception as exc:  # noqa: BLE001 - recovery cron re-schedules RUNNING runs
            logger.error("Could not schedule workflow run %s (error type %s)", run_id, type(exc).__name__)
            return False
        return True
