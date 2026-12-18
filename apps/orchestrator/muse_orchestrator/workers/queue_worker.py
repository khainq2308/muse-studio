from __future__ import annotations

import asyncio
import inspect
import logging
import os
import threading
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from arq import cron, func
from arq.connections import RedisSettings
from muse_orchestrator.application.reference_image_service import (
    POLL_TIMEOUT_SECONDS as REFERENCE_IMAGE_POLL_TIMEOUT_SECONDS,
    ReferenceImageService,
)
from muse_orchestrator.application.clip_check_service import ClipCheckService
from muse_orchestrator.application.frame_qc_service import FrameQcService
from muse_orchestrator.application.script_logic_service import ScriptLogicService
from muse_orchestrator.application.script_normalization_service import ScriptNormalizationService
from muse_orchestrator.application.workflow_runner import WorkflowRunner
from muse_orchestrator.core.config import SecretRedactor, settings
from muse_orchestrator.core.database import AsyncSessionLocal
from muse_orchestrator.infrastructure.repositories import ExportJobStateConflict, StudioRepository
from muse_orchestrator.models.domain import (
    Asset,
    ExportJobRecord,
    ExportJobState,
    QueueTaskState,
)
from muse_orchestrator.services.asset_storage import media_rel_path
from muse_orchestrator.services.arq_dispatch import (
    enqueue_export_job,
    enqueue_frame_qc_batch,
    enqueue_generation_step,
    enqueue_reference_image_job,
)
from muse_orchestrator.services.generation_queue import (
    GENERATION_STEP_JOB_TIMEOUT_SECONDS,
    GenerationQueueService,
    StaleGenerationStepJob,
)
from muse_orchestrator.services.maintenance_service import cleanup_orphan_media
from muse_orchestrator.services.workflow_dispatch import WorkflowDispatcher, enqueue_workflow_advance
from muse_orchestrator.services.timeline_service import (
    ExportAudioTrack,
    ExportCanceledError,
    ExportClip,
    ExportError,
    TimelineValidationService,
)

logger = logging.getLogger(__name__)

# Must exceed the FFmpeg render timeout plus output verification (ARCH-005; validated in
# core/config.py Settings and tests/test_limits_consistency.py). Env: EXPORT_JOB_TIMEOUT_SECONDS.
EXPORT_JOB_TIMEOUT_SECONDS = settings.export_job_timeout_seconds
# A RUNNING export older than this has outlived any possible worker job (timeout + grace).
EXPORT_STALE_RUNNING_AFTER_SECONDS = EXPORT_JOB_TIMEOUT_SECONDS + 300
_EXPORT_STARTED_AT_KEY = "worker_started_at"
# Recovery cron bound: at most this many active tasks are (re)scheduled per run.
RECOVERY_MAX_TASKS_PER_RUN = 500
# Recovery cron bound for RUNNING workflow runs that nobody is advancing.
WORKFLOW_RECOVERY_MAX_RUNS_PER_RUN = 200
# How long a cancelled export waits for the render thread to kill FFmpeg and clean up.
_EXPORT_CANCEL_GRACE_SECONDS = 30.0
# How often a RUNNING render checks whether the API canceled the job (state CANCELED).
_EXPORT_CANCEL_POLL_SECONDS = 1.0


def _accepts_kwarg(function: Any, name: str) -> bool:
    """True when ``function`` accepts keyword ``name`` (test doubles may not)."""
    try:
        parameters = inspect.signature(function).parameters
    except (TypeError, ValueError):
        return False
    return name in parameters or any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in parameters.values()
    )


async def process_generation_task_step(
    ctx: dict[str, Any], task_id: str, schedule_token: str | None = None
) -> dict[str, Any]:
    """
    ARQ Worker Job: chạy một bước của task và lên lịch poll tiếp theo theo backoff.

    ``schedule_token`` identifies the task version this job was scheduled for. A job
    superseded by a newer step (manual tick/step, resume, recovery) exits without
    stepping or scheduling, so each task keeps exactly one step chain. Jobs without a
    token (scheduled by an older release) still run once.
    """
    async with AsyncSessionLocal() as db:
        try:
            task = await GenerationQueueService.step_task(
                db, task_id, expected_schedule_token=schedule_token
            )
        except StaleGenerationStepJob:
            return {
                "task_id": task_id,
                "state": "stale_job_skipped",
                "external_task_id": None,
                "next_poll_delay_seconds": None,
                "auto_enqueued_task_ids": [],
            }
        redis = ctx.get("redis")
        if redis:
            await enqueue_generation_step(redis, task)

        # Frame-chain auto-continue: once an upstream shot succeeds, enqueue and schedule
        # its downstream shots that are now ready (same rules as POST /batch/tick).
        auto_enqueued: list[str] = []
        if task.state == QueueTaskState.SUCCEEDED:
            repository = StudioRepository(db)
            results = await GenerationQueueService.auto_enqueue_ready_frame_chain_shots(
                repository, task.project_id, upstream_shot_id=task.shot_id
            )
            for _shot, downstream_task, _created in results:
                if redis:
                    await enqueue_generation_step(
                        redis,
                        downstream_task,
                        immediate=(
                            downstream_task.state == QueueTaskState.QUEUED
                            and not downstream_task.external_task_id
                        ),
                    )
                auto_enqueued.append(downstream_task.id)
        return {
            "task_id": task.id,
            "state": task.state.value,
            "external_task_id": task.external_task_id,
            "next_poll_delay_seconds": task.next_poll_delay_seconds,
            "auto_enqueued_task_ids": auto_enqueued,
        }


async def recover_pending_generation_tasks_job(ctx: dict[str, Any]) -> dict[str, int]:
    """Recover queued/running DB tasks after a worker restart or a failed enqueue."""
    redis = ctx.get("redis")
    if redis is None:
        return {"found": 0, "scheduled": 0}

    async with AsyncSessionLocal() as db:
        tasks = await StudioRepository(db).list_active_generation_tasks_for_recovery(
            RECOVERY_MAX_TASKS_PER_RUN
        )
        scheduled = 0
        for task in tasks:
            if await enqueue_generation_step(redis, task):
                scheduled += 1
        return {"found": len(tasks), "scheduled": scheduled}


async def advance_workflow_run(ctx: dict[str, Any], run_id: str) -> dict[str, Any]:
    """ARQ Worker Job: continue a RUNNING workflow run from the persisted task/export states.

    Takes the run's advance lease (conditional UPDATE); when another advancer holds it the
    job exits (``busy``) and that advancer schedules the follow-up itself. The runner
    schedules the next deferred job (5 -> 30 s backoff) while a node is still waiting.
    """
    async with AsyncSessionLocal() as db:
        runner = WorkflowRunner(StudioRepository(db), WorkflowDispatcher(ctx.get("redis")))
        status = await runner.advance_with_lease(run_id)
        return {"run_id": run_id, "status": status}


async def recover_running_workflow_runs_job(ctx: dict[str, Any]) -> dict[str, int]:
    """Re-schedule RUNNING workflow runs whose advance job was lost (restart, Redis outage).

    Only runs without a live lease are picked; the job id encodes the run's poll count so a
    still-queued deferred job deduplicates the re-enqueue.
    """
    redis = ctx.get("redis")
    if redis is None:
        return {"found": 0, "scheduled": 0}
    async with AsyncSessionLocal() as db:
        runs = await StudioRepository(db).list_running_workflow_runs_for_recovery(
            WORKFLOW_RECOVERY_MAX_RUNS_PER_RUN, datetime.now(timezone.utc)
        )
        scheduled = 0
        for run in runs:
            if await enqueue_workflow_advance(redis, run.id, run.poll_count, delay_seconds=0.0):
                scheduled += 1
        return {"found": len(runs), "scheduled": scheduled}


# Several chat turns of up to ~6 minutes each, plus waits while the gateway account is busy.
NORMALIZE_SCRIPT_JOB_TIMEOUT_SECONDS = 3600


async def normalize_script_job(ctx: dict[str, Any], job_id: str) -> dict[str, Any]:
    """ARQ Worker Job: convert one QUEUED script into a MuseFlow v2 draft with the chat model."""
    async with AsyncSessionLocal() as db:
        state = await ScriptNormalizationService(StudioRepository(db)).run_job(job_id)
    return {"job_id": job_id, "state": state}


# Busy-account waits (about 10 minutes) plus up to three dispatches polled for 15 minutes each.
REFERENCE_IMAGE_JOB_TIMEOUT_SECONDS = 600 + 3 * REFERENCE_IMAGE_POLL_TIMEOUT_SECONDS + 300


async def reference_image_job(ctx: dict[str, Any], job_id: str) -> dict[str, Any]:
    """ARQ Worker Job: render one QUEUED reference image (Story Bible entry or shot first frame)."""
    async with AsyncSessionLocal() as db:
        state = await ReferenceImageService(StudioRepository(db)).run_job(job_id)
        await _check_new_first_frames(ctx, db, {job_id: state})
    return {"job_id": job_id, "state": state}


async def _check_new_first_frames(ctx: dict[str, Any], db: Any, states: dict[str, str]) -> None:
    """Schedule the vision check of the first frames just drawn; never fails the image job."""
    service = FrameQcService(StudioRepository(db))
    try:
        queued = await service.stage_after_first_frames(states)
    except Exception as exc:  # noqa: BLE001 - the frames are stored; the check can be started by hand
        logger.warning("Could not stage the automatic first-frame check (error type %s)", type(exc).__name__)
        return
    for project_id, shot_ids in queued.items():
        try:
            if not await enqueue_frame_qc_batch(ctx["redis"], project_id, shot_ids):
                raise RuntimeError("the queue refused the job")
        except Exception as exc:  # noqa: BLE001 - never fail the image job; do not leave the shots "queued"
            logger.warning("Could not schedule the automatic first-frame check (error type %s)", type(exc).__name__)
            await service.release_unscheduled(shot_ids)


# A batch renders up to MAX_BATCH_JOBS images in sequence (about 1 minute each when the account is free).
REFERENCE_IMAGE_BATCH_TIMEOUT_SECONDS = 8 * 3600


async def reference_image_batch_job(ctx: dict[str, Any], job_ids: list[str]) -> dict[str, Any]:
    """ARQ Worker Job: render a batch of QUEUED reference images one after another."""
    async with AsyncSessionLocal() as db:
        states = await ReferenceImageService(StudioRepository(db)).run_batch(job_ids)
        await _check_new_first_frames(ctx, db, states)
    return {"states": states}


# Up to MAX_QC_BATCH chat turns of about 30 s, plus waits while the gateway account is busy.
FRAME_QC_BATCH_TIMEOUT_SECONDS = 4 * 3600


# Three samples of one or two chat turns each, plus waits while the gateway account is busy; the rules
# pilot samples up to its cap.
CLIP_CHECK_TIMEOUT_SECONDS = 3600


# One chat turn per 12 shots, plus waits while the gateway account is busy.
LOGIC_REVIEW_TIMEOUT_SECONDS = 3600


async def logic_review_job(ctx: dict[str, Any], project_id: str) -> dict[str, Any]:
    """ARQ Worker Job: review a project's script for story-logic faults with the chat model."""
    async with AsyncSessionLocal() as db:
        state = await ScriptLogicService(StudioRepository(db)).run_staged(project_id)
    return {"project_id": project_id, "state": state}


async def clip_check_job(ctx: dict[str, Any], take_id: str) -> dict[str, Any]:
    """ARQ Worker Job: check frames sampled inside one take against the cast's references."""
    async with AsyncSessionLocal() as db:
        state = await ClipCheckService(StudioRepository(db)).run_staged(take_id)
    return {"take_id": take_id, "state": state}


async def frame_qc_batch_job(ctx: dict[str, Any], project_id: str, shot_ids: list[str]) -> dict[str, Any]:
    """ARQ Worker Job: check queued shot first frames against the Story Bible, one after another."""
    async with AsyncSessionLocal() as db:
        service = FrameQcService(StudioRepository(db))
        states = await service.run_batch(project_id, shot_ids)
        try:
            redraws = await service.stage_redraws(project_id, [s for s, state in states.items() if state == "done"])
        except Exception as exc:  # noqa: BLE001 - the checks are stored; a redraw can be started by hand
            logger.warning("Could not stage first-frame redraws (error type %s)", type(exc).__name__)
            redraws = []
    for job_id in redraws:
        try:
            await enqueue_reference_image_job(ctx["redis"], job_id)
        except Exception as exc:  # noqa: BLE001 - the job stays queued and can be retried from the Studio
            logger.warning("Could not schedule a first-frame redraw (error type %s)", type(exc).__name__)
    return {"states": states, "redraws": redraws}


async def process_export_job(ctx: dict[str, Any], export_id: str) -> dict[str, Any]:
    """
    ARQ Worker Job: render one persisted QUEUED export job with FFmpeg.

    The API endpoint only validates and persists the job; the render (a blocking
    FFmpeg subprocess that can take minutes) happens here so no HTTP request is
    held open for the duration. The resolved clip plan was stored on the job at
    launch time; a clip file that vanished since then fails the render and the
    job is recorded FAILED, exactly like a render error.
    """
    async with AsyncSessionLocal() as db:
        repository = StudioRepository(db)
        job = await repository.get_export_job(export_id)
        if job is None:
            return {"export_id": export_id, "state": "missing"}
        if job.state != ExportJobState.QUEUED:
            return {"export_id": export_id, "state": job.state.value}

        job.state = ExportJobState.RUNNING
        manifest = dict(job.manifest_snapshot_json or {})
        manifest[_EXPORT_STARTED_AT_KEY] = datetime.now(timezone.utc).isoformat()
        job.manifest_snapshot_json = manifest
        try:
            # Guarded: a cancel that landed between the read above and now wins.
            await repository.update_export_job(job, expected_states=(ExportJobState.QUEUED,))
        except ExportJobStateConflict as conflict:
            return {"export_id": export_id, "state": _state_value(conflict.current_state)}

        out_dir = os.path.join(settings.media_root, job.project_id, "exports")
        cancel_event = threading.Event()

        try:
            clips = [ExportClip(**clip) for clip in manifest.get("resolved_clips", [])]
            audio_tracks = [
                ExportAudioTrack(**track) for track in manifest.get("resolved_audio_tracks") or []
            ]
            # Defense in depth for restored/tampered jobs: every input must live in MEDIA_ROOT.
            for clip in clips:
                if not _path_inside_media_root(clip.path):
                    raise ExportError("Export clip path resolves outside MEDIA_ROOT; refusing to render.")
            for track in audio_tracks:
                if not _path_inside_media_root(track.path):
                    raise ExportError("Export audio path resolves outside MEDIA_ROOT; refusing to render.")

            # FFmpeg is a blocking subprocess; keep it off the worker event loop. On ARQ
            # cancellation the event makes the render kill its FFmpeg child and remove the
            # partial output; we wait for that before marking the job FAILED.
            render_kwargs: dict[str, Any] = {
                "output_dir": out_dir,
                "export_id": export_id,
                "fps": job.fps,
                "resolution": job.resolution,
                "clips": clips,
            }
            if audio_tracks:
                # Passed unconditionally: a renderer that cannot mix them must fail, not drop them.
                render_kwargs["audio_tracks"] = audio_tracks
            render = TimelineValidationService.render_and_probe_mp4
            if _accepts_kwarg(render, "cancel_event"):
                render_kwargs["cancel_event"] = cancel_event
            if _accepts_kwarg(render, "title_card") and manifest.get("title_card"):
                render_kwargs["title_card"] = manifest["title_card"]
            if (
                _accepts_kwarg(render, "subtitle_content")
                and manifest.get("has_subtitles")
                and manifest.get("subtitle_content")
            ):
                render_kwargs["subtitle_content"] = manifest["subtitle_content"]
                if _accepts_kwarg(render, "subtitle_format"):
                    render_kwargs["subtitle_format"] = manifest.get("subtitle_format", "srt")
            render_future = asyncio.ensure_future(asyncio.to_thread(render, **render_kwargs))
            # An API cancel only flips the stored state; this watcher turns it into the
            # cancel event so the render thread kills FFmpeg (the API may be another process).
            watcher = asyncio.ensure_future(_watch_export_cancellation(export_id, cancel_event))
            try:
                out_path, size_bytes, sha256_hex, ffmpeg_args, probe_meta = await asyncio.shield(
                    render_future
                )
            except asyncio.CancelledError:
                cancel_event.set()
                if not render_future.done():
                    await asyncio.wait({render_future}, timeout=_EXPORT_CANCEL_GRACE_SECONDS)
                if render_future.done() and not render_future.cancelled():
                    render_future.exception()  # consume ExportCanceledError / result
                raise
            finally:
                watcher.cancel()
            if not probe_meta.get("valid"):
                raise ExportError(
                    "File export không vượt qua kiểm tra FFprobe.",
                    ffmpeg_args=ffmpeg_args,
                    probe_meta=probe_meta,
                )
        except ExportCanceledError:
            # FFmpeg was killed and the partial output removed by the render. The API already
            # stored CANCELED; only a render canceled without that (should not happen) needs
            # a terminal state here, written with the same guard so CANCELED is never replaced.
            return await _finish_export_canceled(repository, job, export_id)
        except ExportError as exc:
            job.state = ExportJobState.FAILED
            job.ffmpeg_args_json = exc.ffmpeg_args or []
            job.ffprobe_verification_json = exc.probe_meta or {}
            job.error_message_redacted = SecretRedactor.redact_text(exc.message)
            job.finished_at = datetime.now(timezone.utc)
            return await _persist_export_terminal(repository, job, export_id)
        except Exception as exc:
            job.state = ExportJobState.FAILED
            job.error_message_redacted = f"Unexpected export worker error ({type(exc).__name__})."
            job.finished_at = datetime.now(timezone.utc)
            return await _persist_export_terminal(repository, job, export_id)
        except BaseException as exc:
            # CancelledError (ARQ job timeout / shutdown) must not leave the job RUNNING
            # forever. The current session may be mid-statement, so use a fresh one.
            await _mark_export_failed_fresh_session(
                export_id,
                f"Export worker was interrupted ({type(exc).__name__}); the render did not complete.",
            )
            raise

        asset_id = f"ast_exp_{uuid.uuid4().hex[:8]}"
        try:
            probe_meta["unsupported_features"] = manifest.get("unsupported_features", [])
            asset = Asset(
                id=asset_id,
                project_id=job.project_id,
                asset_type="video",
                filename=f"{job.project_id}_{export_id}.mp4",
                storage_rel_path=media_rel_path(out_path, settings.media_root),
                mime_type="video/mp4",
                size_bytes=size_bytes,
                sha256=sha256_hex,
                is_locked_reference=False,
            )
            job.state = ExportJobState.SUCCEEDED
            job.output_asset_id = asset_id
            job.ffmpeg_args_json = ffmpeg_args
            job.ffprobe_verification_json = probe_meta
            job.finished_at = datetime.now(timezone.utc)
            await repository.create_export_result(asset, job)
        except ExportJobStateConflict as conflict:
            # Canceled (or otherwise finalised) while the render finished: nothing was
            # written, so drop the rendered file and register no asset.
            _discard_file(out_path)
            return {"export_id": export_id, "state": _state_value(conflict.current_state)}
        except BaseException as exc:
            # Persisting the verified result failed (DB error or cancellation): never leave
            # a RUNNING job or an untracked MP4 behind.
            _discard_file(out_path)
            await _mark_export_failed_fresh_session(
                export_id,
                f"Export result could not be saved ({type(exc).__name__}); the rendered file was discarded.",
            )
            if isinstance(exc, Exception):
                return {"export_id": export_id, "state": ExportJobState.FAILED.value}
            raise
        return {
            "export_id": export_id,
            "state": ExportJobState.SUCCEEDED.value,
            "output_asset_id": asset_id,
        }


def _state_value(state: ExportJobState | None) -> str:
    return state.value if state is not None else "missing"


async def _watch_export_cancellation(export_id: str, cancel_event: threading.Event) -> None:
    """Set ``cancel_event`` once the export's stored state becomes CANCELED.

    Uses a fresh short-lived session per poll (the worker's own session belongs to the job
    flow). A transient DB error is logged by type only and retried on the next poll.
    """
    while not cancel_event.is_set():
        await asyncio.sleep(_EXPORT_CANCEL_POLL_SECONDS)
        try:
            async with AsyncSessionLocal() as poll_session:
                state = await StudioRepository(poll_session).get_export_job_state(export_id)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - keep rendering; the next poll retries
            logger.warning(
                "Could not poll cancel state of export %s (error type %s)", export_id, type(exc).__name__
            )
            continue
        if state == ExportJobState.CANCELED:
            cancel_event.set()


async def _persist_export_terminal(
    repository: StudioRepository, job: ExportJobRecord, export_id: str
) -> dict[str, Any]:
    """Write a terminal state for a RUNNING job unless another writer (a cancel) won."""
    terminal = job.state
    try:
        await repository.update_export_job(job, expected_states=(ExportJobState.RUNNING,))
    except ExportJobStateConflict as conflict:
        return {"export_id": export_id, "state": _state_value(conflict.current_state)}
    return {"export_id": export_id, "state": terminal.value}


async def _finish_export_canceled(
    repository: StudioRepository, job: ExportJobRecord, export_id: str
) -> dict[str, Any]:
    job.state = ExportJobState.CANCELED
    job.error_message_redacted = "Export was canceled; the render was stopped."
    job.finished_at = datetime.now(timezone.utc)
    return await _persist_export_terminal(repository, job, export_id)


def _discard_file(path: str) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass


def _path_inside_media_root(path: str) -> bool:
    root = os.path.realpath(settings.media_root)
    try:
        resolved = os.path.realpath(path)
        return os.path.commonpath([root, resolved]) == root
    except (TypeError, ValueError):
        return False


async def _mark_export_failed_fresh_session(export_id: str, message: str) -> None:
    try:
        async with AsyncSessionLocal() as fresh:
            repository = StudioRepository(fresh)
            job = await repository.get_export_job(export_id)
            if job is None or job.state != ExportJobState.RUNNING:
                return
            job.state = ExportJobState.FAILED
            job.error_message_redacted = SecretRedactor.redact_text(message)
            job.finished_at = datetime.now(timezone.utc)
            await repository.update_export_job(job, expected_states=(ExportJobState.RUNNING,))
    except ExportJobStateConflict:
        return  # canceled/finished concurrently; keep that state
    except Exception as exc:  # noqa: BLE001 - never mask the original interruption
        logger.error(
            "Could not mark interrupted export %s as FAILED (error type %s); the stale-RUNNING sweep will retry",
            export_id,
            type(exc).__name__,
        )


def _export_started_at(job: ExportJobRecord) -> datetime | None:
    raw = (job.manifest_snapshot_json or {}).get(_EXPORT_STARTED_AT_KEY)
    started: datetime | None = None
    if isinstance(raw, str):
        try:
            started = datetime.fromisoformat(raw)
        except ValueError:
            started = None
    if started is None:
        started = job.created_at
    if started is not None and started.tzinfo is None:
        started = started.replace(tzinfo=timezone.utc)
    return started


async def fail_stale_running_export_jobs(db: Any, now: datetime | None = None) -> int:
    """Mark RUNNING exports FAILED once they are older than any possible worker job."""
    repository = StudioRepository(db)
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(seconds=EXPORT_STALE_RUNNING_AFTER_SECONDS)
    failed = 0
    running_ids = [job.id for job in await repository.list_export_jobs_in_state(ExportJobState.RUNNING)]
    for export_id in running_ids:
        # Re-read per job: a guarded-write conflict rolls the session back and expires it.
        job = await repository.get_export_job(export_id)
        if job is None or job.state != ExportJobState.RUNNING:
            continue
        started = _export_started_at(job)
        if started is None or started > cutoff:
            continue
        job.state = ExportJobState.FAILED
        job.error_message_redacted = (
            "Export worker stopped without finishing (stale RUNNING job); please launch the export again."
        )
        job.finished_at = datetime.now(timezone.utc)
        try:
            await repository.update_export_job(job, expected_states=(ExportJobState.RUNNING,))
        except ExportJobStateConflict:
            continue  # canceled/finished concurrently; keep that state
        failed += 1
    return failed


async def recover_pending_export_jobs_job(ctx: dict[str, Any]) -> dict[str, int]:
    """Re-enqueue QUEUED exports and fail RUNNING exports abandoned by a dead/timed-out worker."""
    redis = ctx.get("redis")
    async with AsyncSessionLocal() as db:
        stale_failed = await fail_stale_running_export_jobs(db)
        if redis is None:
            return {"found": 0, "scheduled": 0, "stale_failed": stale_failed}
        jobs = await StudioRepository(db).list_export_jobs_in_state(ExportJobState.QUEUED)
        scheduled = 0
        for job in jobs:
            if await enqueue_export_job(redis, job.id):
                scheduled += 1
        return {"found": len(jobs), "scheduled": scheduled, "stale_failed": stale_failed}


async def cleanup_orphan_media_job(ctx: dict[str, Any]) -> dict[str, Any]:
    """M7 (cron): delete orphan media files older than the retention window."""
    async with AsyncSessionLocal() as db:
        report = await cleanup_orphan_media(
            db,
            settings.media_root,
            settings.orphan_cleanup_retention_hours,
            dry_run=False,
        )
        return {
            "deleted": report["deleted"],
            "freed_bytes": report["freed_bytes"],
            "scanned_orphans": report["scanned_orphans"],
            "errors": report["errors"],
        }


class WorkerSettings:
    functions = [
        # keep_result=0 releases the job ID as soon as a step finishes, so recovery can
        # re-enqueue the same DB state; the timeout covers the longest dispatch lease.
        func(
            process_generation_task_step,
            timeout=GENERATION_STEP_JOB_TIMEOUT_SECONDS,
            keep_result=0,
        ),
        # FFmpeg exports can render for up to the 1800s subprocess timeout, far
        # beyond the default job timeout below.
        func(process_export_job, timeout=EXPORT_JOB_TIMEOUT_SECONDS),
        func(normalize_script_job, timeout=NORMALIZE_SCRIPT_JOB_TIMEOUT_SECONDS, max_tries=1),
        func(reference_image_job, timeout=REFERENCE_IMAGE_JOB_TIMEOUT_SECONDS, max_tries=1),
        func(reference_image_batch_job, timeout=REFERENCE_IMAGE_BATCH_TIMEOUT_SECONDS, max_tries=1),
        func(frame_qc_batch_job, timeout=FRAME_QC_BATCH_TIMEOUT_SECONDS, max_tries=1),
        func(clip_check_job, timeout=CLIP_CHECK_TIMEOUT_SECONDS, max_tries=1),
        func(logic_review_job, timeout=LOGIC_REVIEW_TIMEOUT_SECONDS, max_tries=1),
        # keep_result=0 releases the job id so recovery can re-enqueue the same poll count.
        func(advance_workflow_run, timeout=GENERATION_STEP_JOB_TIMEOUT_SECONDS, keep_result=0),
        recover_pending_generation_tasks_job,
        recover_running_workflow_runs_job,
        recover_pending_export_jobs_job,
        cleanup_orphan_media_job,
    ]
    redis_settings = RedisSettings.from_dsn(settings.redis_url)
    cron_jobs = [
        # Re-enqueue DB tasks once per minute. Stable job IDs prevent duplicate queue entries.
        cron(recover_pending_generation_tasks_job, second=0),
        # Same recovery for export jobs whose initial dispatch failed.
        cron(recover_pending_export_jobs_job, second=20),
        # Same recovery for RUNNING workflow runs whose deferred advance job was lost.
        cron(recover_running_workflow_runs_job, second=40),
        *(
            [cron(cleanup_orphan_media_job, hour=2, minute=30)]
            if settings.orphan_cleanup_enabled
            else []
        ),
    ]
    max_jobs = 20
    job_timeout = GENERATION_STEP_JOB_TIMEOUT_SECONDS
