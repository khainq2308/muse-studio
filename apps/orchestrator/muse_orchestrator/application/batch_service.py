"""Batch render launch use case (M5), shared by the HTTP route and workflow executors.

One code path enforces the mock-provider gate (ADR-012), the model rule (ADR-014), the
``only_changed`` smart cache with the legacy prompt-hash rule (ADR-010), the shared
enqueue guard and the content-derived idempotency keys of ``enqueue_shot_generation``.
Scheduling the created tasks on Redis is left to the caller (HTTP request or worker),
which must do it only after this use case committed.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Any

from muse_orchestrator.application.frame_qc_service import qc_passed
from muse_orchestrator.application.pipeline_service import (
    PipelineService,
    ShotPromptHashes,
)
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.core.config import (
    MOCK_PROVIDER_DISABLED_CATEGORY,
    MOCK_PROVIDER_DISABLED_MESSAGE,
    settings,
)
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import (
    SCHEDULABLE_GENERATION_TASK_STATES,
    BatchRenderJobRecord,
    GenerationTaskRecord,
    ProviderConnection,
    ShotGenerationState,
    ShotRecord,
)
from muse_orchestrator.services.generation_guards import resolve_generation_model_id
from muse_orchestrator.services.generation_queue import (
    GenerationQueueService,
    conditioning_first_frame_of,
)

BATCH_SHOT_CAP_CATEGORY = "workflow_shot_cap_exceeded"


def mock_provider_disabled_error() -> ApplicationError:
    """The shared 422 envelope (``category``/``retryable``) for a disabled mock provider."""
    return ApplicationError(
        422, MOCK_PROVIDER_DISABLED_MESSAGE, category=MOCK_PROVIDER_DISABLED_CATEGORY, retryable=False
    )


def is_mock_disabled(conn: Any) -> bool:
    return conn.provider_type == "mock" and not settings.mock_provider_allowed


def frame_chain_warnings(conn: Any, shots: list[Any], skipped: list[str]) -> list[dict[str, Any]]:
    """Warn when frame-chained shots will render on a connection that has not shown
    real first-frame conditioning; such gateways may silently ignore the frame."""
    status_value = (conn.capabilities_snapshot or {}).get("video_first_frame", "unknown")
    if status_value == "supported":
        return []
    chained = [
        s.id for s in shots
        if s.continuity_mode == "frame_chain" and s.previous_shot_id and s.id not in skipped
    ]
    if not chained:
        return []
    return [{
        "code": "frame_chain_continuity_not_guaranteed",
        "message": (
            f"Connection '{conn.name}' first-frame conditioning is '{status_value}': frame-chained "
            "shots will render, but the video may not start from the previous shot's last frame. "
            "Run a connection test against a gateway that advertises video_first_frame support."
        ),
        "shot_ids": chained,
    }]


def first_frame_qc_warnings(held: list[str]) -> list[dict[str, Any]]:
    """Name the shots the first-frame check gate held back."""
    if not held:
        return []
    return [{
        "code": "first_frame_qc_not_passed",
        "message": (
            f"{len(held)} shot chưa được tạo video vì khung đầu chưa qua kiểm tra (đang chờ, cần xem lại hoặc "
            "chưa kiểm tra). Duyệt hoặc vẽ lại khung đầu, rồi chạy lại."
        ),
        "shot_ids": held,
    }]


@dataclass
class BatchLaunchResult:
    batch_id: str
    connection: ProviderConnection
    model_id: str
    total_shots: int
    enqueued_task_ids: list[str]
    skipped_shot_ids: list[str]
    blocked_shot_ids: list[str]
    warnings: list[dict[str, Any]]
    # Committed tasks the caller must publish to the scheduler (never before commit).
    tasks_to_schedule: list[GenerationTaskRecord] = field(default_factory=list)

    def as_response(self) -> dict[str, Any]:
        return {
            "batch_id": self.batch_id,
            "total_shots": self.total_shots,
            "enqueued_count": len(self.enqueued_task_ids),
            "skipped_unchanged_count": len(self.skipped_shot_ids),
            "blocked_count": len(self.blocked_shot_ids),
            "enqueued_task_ids": self.enqueued_task_ids,
            "skipped_shot_ids": self.skipped_shot_ids,
            "blocked_shot_ids": self.blocked_shot_ids,
            "warnings": self.warnings,
        }


@dataclass(frozen=True)
class BatchConnectionChoice:
    connection: ProviderConnection
    model_id: str


class BatchLaunchService:
    def __init__(self, repository: StudioRepository, pipeline: PipelineService | None = None) -> None:
        self.repository = repository
        self.pipeline = pipeline or PipelineService(repository)

    async def resolve_connection_and_model(
        self, connection_id: str, model_id: str | None
    ) -> BatchConnectionChoice:
        """Connection must exist and be enabled; model per ADR-014; mock gate per ADR-012."""
        conn = await self.repository.get_connection(connection_id)
        if not conn or not conn.enabled:
            raise ApplicationError(400, "Connection không tồn tại hoặc đang bị tắt.")
        # Resolve the model once, up front: enqueue refusals below are recorded as "blocked"
        # shots, which would hide a client error (missing model / disabled mock provider).
        try:
            resolved = resolve_generation_model_id(conn, model_id, "video")
        except ValueError as exc:
            raise ApplicationError(422, str(exc)) from exc
        if is_mock_disabled(conn):
            raise mock_provider_disabled_error()
        return BatchConnectionChoice(connection=conn, model_id=resolved)

    async def validate_scene(self, project_id: str, scene_id: str | None) -> None:
        if scene_id is None:
            return
        scene = await self.repository.get_scene(scene_id)
        if scene is None:
            raise ApplicationError(404, "Scene không tồn tại.")
        if scene.project_id != project_id:
            raise ApplicationError(422, "Scene không thuộc project đang thao tác.")

    async def _skip_unchanged(
        self,
        shot: ShotRecord,
        prompt_hashes: dict[str, ShotPromptHashes],
        conn: ProviderConnection,
        model_id: str,
    ) -> bool:
        """Smart cache: skip only when the selected take matches the current prompt_hash
        (or, for a take enqueued before the prompt version marker, the computed legacy
        hash), the requested model and the conditioning frame the resolver yields now."""
        if not (shot.generation_state == ShotGenerationState.SUCCEEDED and shot.selected_take_id):
            return False
        repository = self.repository
        sel_take = await repository.get_shot_take(shot.selected_take_id)
        sel_task = (
            await repository.get_generation_task(sel_take.task_id) if sel_take is not None else None
        )
        hashes = prompt_hashes.get(shot.id) or ShotPromptHashes(shot.prompt_hash, shot.prompt_hash)
        if not (
            sel_take is not None
            and hashes.take_is_current(sel_take.prompt_hash, sel_task)
            and sel_take.model_id == model_id
        ):
            return False
        conditioning = await GenerationQueueService.resolve_conditioning_frame(
            repository.session, shot
        )
        return (
            not conditioning.missing
            and sel_task is not None
            and sel_task.connection_id == conn.id
            and conditioning_first_frame_of(sel_task) == conditioning.asset_id
        )

    async def launch(
        self,
        project_id: str,
        *,
        connection_id: str,
        scene_id: str | None = None,
        shot_ids: list[str] | None = None,
        model_id: str | None = None,
        only_changed: bool = True,
        priority_shot_ids: list[str] | None = None,
        max_enqueue: int | None = None,
        require_first_frame_qc: bool = False,
    ) -> BatchLaunchResult:
        """
        Fan-out N shots thành các task bất đồng bộ (Mục 3.7, M5 & Tiêu chí nghiệm thu #6, #10 PRD):
        - Tự động chạy Continuity Linter trước khi đưa vào queue.
        - Không gửi request cho các shot bị BLOCKED_REFERENCE.
        - Tạm khoá các shot có continuity_mode == 'frame_chain' nếu shot phía trước chưa hoàn tất.
        - Nếu only_changed=True: Không render lại những shot đã succeeded và không đổi prompt_hash.

        ``max_enqueue`` (workflow executors) refuses the whole launch, before any task is
        created, when more shots than the cap would be enqueued.
        """
        repository = self.repository
        if not await repository.get_project(project_id):
            raise ApplicationError(404, "Project không tồn tại.")

        # Validate the scene before recompiling prompts or creating a batch job.
        await self.validate_scene(project_id, scene_id)
        choice = await self.resolve_connection_and_model(connection_id, model_id)
        conn, resolved_model_id = choice.connection, choice.model_id
        priority = set(priority_shot_ids or [])

        # Biên dịch lại toàn bộ prompt_hash và lint_report_json mới nhất
        all_shots, prompt_hashes = await self.pipeline.recompile_project_shots_with_prompt_hashes(
            project_id
        )

        target_shots = [
            s for s in all_shots
            if (scene_id is None or s.scene_id == scene_id)
            and (shot_ids is None or s.id in shot_ids)
        ]

        candidates: list[ShotRecord] = []
        skipped_shot_ids: list[str] = []
        for s in target_shots:
            if only_changed and await self._skip_unchanged(s, prompt_hashes, conn, resolved_model_id):
                skipped_shot_ids.append(s.id)
                continue
            candidates.append(s)

        # Optional gate: a shot animated from its own first frame waits until that frame passed the
        # vision check; frame-chained shots open on a real upstream frame and are not gated.
        qc_held: list[str] = []
        if require_first_frame_qc:
            qc_held = [
                s.id for s in candidates
                if not (s.continuity_mode == "frame_chain" and s.previous_shot_id)
                and s.first_frame_asset_id and not qc_passed(s)
            ]
            candidates = [s for s in candidates if s.id not in qc_held]

        if max_enqueue is not None and len(candidates) > max_enqueue:
            raise ApplicationError(
                422,
                f"{len(candidates)} shots would be generated, above the cap of {max_enqueue} "
                "shots per workflow run; narrow the run with scene_id or use the batch launch.",
                category=BATCH_SHOT_CAP_CATEGORY,
                retryable=False,
            )

        enqueued_task_ids: list[str] = []
        tasks_to_schedule: list[GenerationTaskRecord] = []
        blocked_shot_ids: list[str] = list(qc_held)
        for s in candidates:
            # Shared guard (lint blockers, BLOCKED_REFERENCE, upstream frame) + one active
            # task per shot are enforced inside enqueue_shot_generation.
            prio = 50 if s.id in priority else max(1, 30 - s.sequence_index)
            try:
                task, _created = await GenerationQueueService.enqueue_shot_generation(
                    db=repository.session,
                    shot=s,
                    conn=conn,
                    task_type="video",
                    model_id=resolved_model_id,
                    priority=prio,
                    force_retry=not only_changed,
                )
            except ValueError:
                blocked_shot_ids.append(s.id)
                continue
            if task.state not in SCHEDULABLE_GENERATION_TASK_STATES:
                # An existing SUCCEEDED/FAILED/CANCELED/POLL_TIMEOUT/PAUSED task for the same
                # inputs: nothing was enqueued (use retry-failed / only_changed=false / resume).
                skipped_shot_ids.append(s.id)
                continue
            enqueued_task_ids.append(task.id)
            tasks_to_schedule.append(task)

        batch_id = f"bat_{uuid.uuid4().hex[:10]}"
        batch_job = BatchRenderJobRecord(
            id=batch_id,
            project_id=project_id,
            scene_id=scene_id,
            connection_id=conn.id,
            model_id=resolved_model_id,
            status="running" if enqueued_task_ids else "completed",
            total_shots=len(target_shots),
            enqueued_count=len(enqueued_task_ids),
            skipped_unchanged_count=len(skipped_shot_ids),
            blocked_count=len(blocked_shot_ids),
            task_ids_json=enqueued_task_ids,
            skipped_shot_ids_json=skipped_shot_ids,
            blocked_shot_ids_json=blocked_shot_ids,
        )
        await repository.create_batch_render_job(batch_job)

        return BatchLaunchResult(
            batch_id=batch_id,
            connection=conn,
            model_id=resolved_model_id,
            total_shots=len(target_shots),
            enqueued_task_ids=enqueued_task_ids,
            skipped_shot_ids=skipped_shot_ids,
            blocked_shot_ids=blocked_shot_ids,
            warnings=[*frame_chain_warnings(conn, target_shots, skipped_shot_ids), *first_frame_qc_warnings(qc_held)],
            tasks_to_schedule=tasks_to_schedule,
        )
