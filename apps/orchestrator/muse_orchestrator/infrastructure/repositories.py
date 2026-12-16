from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from muse_orchestrator.models.domain import (
    Asset,
    AuditEvent,
    Project,
    ProjectRevision,
    ReferenceImageJob,
    ScriptRevision,
    StoryBibleEntry,
    SceneRecord,
    ShotRecord,
    ShotGenerationState,
    ProviderConnection,
    GenerationTaskRecord,
    QueueTaskState,
    SCHEDULABLE_GENERATION_TASK_STATES,
    ShotTakeRecord,
    BatchRenderJobRecord,
    BackupRecord,
    ConnectionAccount,
    StructuredLogRecord,
)
from muse_orchestrator.models.domain import (
    WorkflowDefinition,
    WorkflowVersion,
    WorkflowRun,
    NodeExecution,
    NodeExecutionState,
    WorkflowCacheEntry,
)
from muse_orchestrator.models.domain import (
    ExportJobRecord,
    ExportJobState,
    ShotTakeRecord as TimelineShotTakeRecord,
    TimelineClipRecord,
    TimelineSequenceRecord,
    TimelineTrackRecord,
)


class ExportJobStateConflict(Exception):
    """An export job's stored state no longer matches what the writer expected."""

    def __init__(self, export_id: str, current_state: ExportJobState | None) -> None:
        super().__init__(f"Export {export_id} is no longer in the expected state.")
        self.export_id = export_id
        self.current_state = current_state


class StudioRepository:
    """Persistence adapter. SQLAlchemy queries and transaction boundaries stay here."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    # --- M6 timeline persistence ---

    async def get_timeline_shot_take(
        self, take_id: str
    ) -> TimelineShotTakeRecord | None:
        return await self.session.get(TimelineShotTakeRecord, take_id)

    async def get_timeline_sequence(
        self, sequence_id: str
    ) -> TimelineSequenceRecord | None:
        return await self.session.get(TimelineSequenceRecord, sequence_id)

    async def get_latest_timeline_sequence(
        self, project_id: str
    ) -> TimelineSequenceRecord | None:
        result = await self.session.execute(
            select(TimelineSequenceRecord)
            .where(TimelineSequenceRecord.project_id == project_id)
            .order_by(TimelineSequenceRecord.created_at.desc())
        )
        return result.scalars().first()

    async def list_timeline_clips(self, sequence_id: str) -> list[TimelineClipRecord]:
        result = await self.session.execute(
            select(TimelineClipRecord)
            .where(TimelineClipRecord.sequence_id == sequence_id)
            .order_by(TimelineClipRecord.order_index.asc())
        )
        return list(result.scalars().all())

    async def list_timeline_tracks(self, sequence_id: str) -> list[TimelineTrackRecord]:
        result = await self.session.execute(
            select(TimelineTrackRecord)
            .where(TimelineTrackRecord.sequence_id == sequence_id)
            .order_by(TimelineTrackRecord.track_index.asc())
        )
        return list(result.scalars().all())

    async def create_timeline_bundle(
        self,
        sequence: TimelineSequenceRecord,
        tracks: list[TimelineTrackRecord],
        clips: list[TimelineClipRecord],
    ) -> TimelineSequenceRecord:
        # The models declare ForeignKeys but no relationship(), so the unit of work does
        # not order these INSERTs; flush parents first or PostgreSQL rejects the clips.
        self.session.add(sequence)
        await self.session.flush()
        self.session.add_all(tracks)
        await self.session.flush()
        self.session.add_all(clips)
        await self.session.commit()
        await self.session.refresh(sequence)
        return sequence

    async def create_export_job(self, job: ExportJobRecord) -> ExportJobRecord:
        self.session.add(job)
        await self.session.commit()
        await self.session.refresh(job)
        return job

    async def create_export_result(
        self, asset: Asset, job: ExportJobRecord
    ) -> ExportJobRecord:
        """Store the verified output asset and the SUCCEEDED job in one transaction.

        Raises ``ExportJobStateConflict`` (nothing written) when the job is no longer
        RUNNING, e.g. it was canceled while the render finished.
        """
        await self._guard_export_state(job.id, (ExportJobState.RUNNING,))
        self.session.add_all([asset, job])
        await self.session.commit()
        await self.session.refresh(job)
        return job

    async def get_export_job(self, export_id: str) -> ExportJobRecord | None:
        return await self.session.get(ExportJobRecord, export_id)

    async def get_export_job_state(self, export_id: str) -> ExportJobState | None:
        """Current stored state read straight from the database (never the identity map)."""
        result = await self.session.execute(
            select(ExportJobRecord.state)
            .where(ExportJobRecord.id == export_id)
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def _guard_export_state(
        self, export_id: str, expected_states: tuple[ExportJobState, ...]
    ) -> None:
        """Take the row's write lock only if its state is still one of ``expected_states``.

        The no-op ``SET state = state`` runs inside the caller's transaction, so a concurrent
        cancel either committed first (this raises) or waits and then fails its own guarded
        UPDATE; exactly one of the two terminal writes wins.
        """
        with self.session.no_autoflush:
            result = await self.session.execute(
                update(ExportJobRecord)
                .where(ExportJobRecord.id == export_id, ExportJobRecord.state.in_(expected_states))
                .values(state=ExportJobRecord.state)
                .execution_options(synchronize_session=False)
            )
        if result.rowcount == 0:
            await self.session.rollback()
            raise ExportJobStateConflict(export_id, await self.get_export_job_state(export_id))

    async def cancel_export_job(self, export_id: str, *, message: str) -> bool:
        """Atomically move a QUEUED/RUNNING export to CANCELED; False when it is not active."""
        result = await self.session.execute(
            update(ExportJobRecord)
            .where(
                ExportJobRecord.id == export_id,
                ExportJobRecord.state.in_((ExportJobState.QUEUED, ExportJobState.RUNNING)),
            )
            .values(
                state=ExportJobState.CANCELED,
                error_message_redacted=message,
                finished_at=datetime.now(timezone.utc),
            )
            .execution_options(synchronize_session=False)
        )
        await self.session.commit()
        self.session.expire_all()
        return result.rowcount > 0

    async def list_project_export_jobs(
        self, project_id: str, *, limit: int = 20
    ) -> list[ExportJobRecord]:
        result = await self.session.execute(
            select(ExportJobRecord)
            .where(ExportJobRecord.project_id == project_id)
            .order_by(ExportJobRecord.created_at.desc(), ExportJobRecord.id.desc())
            .limit(limit)
        )
        return list(result.scalars().all())

    async def list_export_jobs_in_state(
        self, state: ExportJobState
    ) -> list[ExportJobRecord]:
        result = await self.session.execute(
            select(ExportJobRecord)
            .where(ExportJobRecord.state == state)
            .order_by(ExportJobRecord.created_at.asc())
        )
        return list(result.scalars().all())

    async def list_active_project_export_jobs(
        self, project_id: str
    ) -> list[ExportJobRecord]:
        """QUEUED/RUNNING exports of one project, i.e. jobs whose render may still read inputs."""
        result = await self.session.execute(
            select(ExportJobRecord)
            .where(
                ExportJobRecord.project_id == project_id,
                ExportJobRecord.state.in_(
                    (ExportJobState.QUEUED, ExportJobState.RUNNING)
                ),
            )
            .order_by(ExportJobRecord.created_at.asc())
        )
        return list(result.scalars().all())

    async def find_project_timeline_references_to_asset(
        self, project_id: str, asset_id: str
    ) -> tuple[
        list[TimelineClipRecord], list[TimelineTrackRecord], list[ExportJobRecord]
    ]:
        """Clip rows and legacy track clip lists of the project's sequences, plus export outputs.

        Clips and tracks are both scoped to the asset's project: assembly validates that
        every clip/audio asset belongs to the project and restore remaps ids per project,
        so a cross-project reference cannot be created through the API.
        """
        clips = list(
            (
                await self.session.execute(
                    select(TimelineClipRecord)
                    .join(
                        TimelineSequenceRecord,
                        TimelineSequenceRecord.id == TimelineClipRecord.sequence_id,
                    )
                    .where(
                        TimelineSequenceRecord.project_id == project_id,
                        TimelineClipRecord.asset_id == asset_id,
                    )
                )
            )
            .scalars()
            .all()
        )
        project_tracks = (
            (
                await self.session.execute(
                    select(TimelineTrackRecord)
                    .join(
                        TimelineSequenceRecord,
                        TimelineSequenceRecord.id == TimelineTrackRecord.sequence_id,
                    )
                    .where(TimelineSequenceRecord.project_id == project_id)
                )
            )
            .scalars()
            .all()
        )
        tracks = [
            track
            for track in project_tracks
            if any(
                isinstance(c, dict) and c.get("asset_id") == asset_id
                for c in (track.clips_json or [])
            )
        ]
        exports = list(
            (
                await self.session.execute(
                    select(ExportJobRecord).where(
                        ExportJobRecord.output_asset_id == asset_id,
                        ExportJobRecord.project_id == project_id,
                    )
                )
            )
            .scalars()
            .all()
        )
        return clips, tracks, exports

    async def update_export_job(
        self,
        job: ExportJobRecord,
        *,
        expected_states: tuple[ExportJobState, ...] | None = None,
    ) -> ExportJobRecord:
        """Persist ``job``; with ``expected_states`` only if the stored state still matches.

        A mismatch raises ``ExportJobStateConflict`` and discards the pending changes, so a
        worker can never overwrite a state (for example CANCELED) set by another process.
        """
        if expected_states is not None:
            await self._guard_export_state(job.id, expected_states)
        self.session.add(job)
        await self.session.commit()
        await self.session.refresh(job)
        return job

    # --- M3 workflow persistence ---

    async def get_workflow_definition(
        self, workflow_id: str
    ) -> WorkflowDefinition | None:
        return await self.session.get(WorkflowDefinition, workflow_id)

    async def get_latest_project_workflow(
        self, project_id: str
    ) -> WorkflowDefinition | None:
        result = await self.session.execute(
            select(WorkflowDefinition)
            .where(WorkflowDefinition.project_id == project_id)
            .order_by(
                WorkflowDefinition.updated_at.desc(),
                WorkflowDefinition.created_at.desc(),
                WorkflowDefinition.id.desc(),
            )
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def get_workflow_version(
        self, workflow_id: str, version_number: int
    ) -> WorkflowVersion | None:
        result = await self.session.execute(
            select(WorkflowVersion).where(
                WorkflowVersion.workflow_id == workflow_id,
                WorkflowVersion.version_number == version_number,
            )
        )
        return result.scalar_one_or_none()

    async def get_workflow_run(self, run_id: str) -> WorkflowRun | None:
        return await self.session.get(WorkflowRun, run_id)

    async def list_node_executions_for_run(self, run_id: str) -> list[NodeExecution]:
        result = await self.session.execute(
            select(NodeExecution).where(NodeExecution.run_id == run_id)
        )
        return list(result.scalars().all())

    async def get_workflow_cache_entry(
        self, cache_key: str
    ) -> WorkflowCacheEntry | None:
        return await self.session.get(WorkflowCacheEntry, cache_key)

    async def has_approved_workflow_gate(
        self, workflow_id: str, version_number: int, node_id: str
    ) -> bool:
        result = await self.session.execute(
            select(NodeExecution.id)
            .join(WorkflowRun, NodeExecution.run_id == WorkflowRun.id)
            .where(
                WorkflowRun.workflow_id == workflow_id,
                WorkflowRun.workflow_version == version_number,
                NodeExecution.node_id == node_id,
                NodeExecution.node_type == "ManualApproval",
                NodeExecution.state == NodeExecutionState.SUCCEEDED,
            )
            .limit(1)
        )
        return result.first() is not None

    async def increment_workflow_version(self, workflow_id: str) -> int:
        """Atomically allocate the next version number (no read-modify-write race)."""
        return (
            await self.session.execute(
                update(WorkflowDefinition)
                .where(WorkflowDefinition.id == workflow_id)
                .values(
                    current_version=WorkflowDefinition.current_version + 1,
                    updated_at=datetime.now(timezone.utc),
                )
                .returning(WorkflowDefinition.current_version)
                .execution_options(synchronize_session=False)
            )
        ).scalar_one()

    async def rollback(self) -> None:
        await self.session.rollback()

    async def refresh_workflow_run(self, run_id: str) -> WorkflowRun | None:
        """Re-read a run straight from the database (never the identity map)."""
        result = await self.session.execute(
            select(WorkflowRun)
            .where(WorkflowRun.id == run_id)
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def refresh_node_executions(self, run_id: str) -> list[NodeExecution]:
        """Node executions of a run re-read from the database (fresh after other commits)."""
        result = await self.session.execute(
            select(NodeExecution)
            .where(NodeExecution.run_id == run_id)
            .execution_options(populate_existing=True)
        )
        return list(result.scalars().all())

    async def get_node_execution(self, node_execution_id: str) -> NodeExecution | None:
        return await self.session.get(NodeExecution, node_execution_id)

    async def list_workflow_runs(self, workflow_id: str, *, limit: int) -> list[WorkflowRun]:
        result = await self.session.execute(
            select(WorkflowRun)
            .where(WorkflowRun.workflow_id == workflow_id)
            .order_by(WorkflowRun.created_at.desc(), WorkflowRun.id.desc())
            .limit(limit)
        )
        return list(result.scalars().all())

    async def list_node_executions_for_runs(
        self, run_ids: list[str]
    ) -> list[NodeExecution]:
        if not run_ids:
            return []
        result = await self.session.execute(
            select(NodeExecution).where(NodeExecution.run_id.in_(run_ids))
        )
        return list(result.scalars().all())

    async def get_latest_completed_node_output(
        self, workflow_id: str, version_number: int, node_id: str
    ) -> dict | None:
        """Output of the newest succeeded/cached execution of a node on one workflow version."""
        result = await self.session.execute(
            select(NodeExecution.output_refs)
            .join(WorkflowRun, NodeExecution.run_id == WorkflowRun.id)
            .where(
                WorkflowRun.workflow_id == workflow_id,
                WorkflowRun.workflow_version == version_number,
                NodeExecution.node_id == node_id,
                NodeExecution.state.in_(
                    (NodeExecutionState.SUCCEEDED, NodeExecutionState.SKIPPED)
                ),
            )
            .order_by(NodeExecution.ended_at.desc().nulls_last(), WorkflowRun.created_at.desc())
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def list_running_workflow_runs_for_recovery(
        self, limit: int, now: datetime
    ) -> list[WorkflowRun]:
        """RUNNING runs nobody is advancing (no lease or an expired one), oldest first."""
        result = await self.session.execute(
            select(WorkflowRun)
            .where(
                WorkflowRun.status == "running",
                or_(WorkflowRun.lease_expires_at.is_(None), WorkflowRun.lease_expires_at < now),
            )
            .order_by(WorkflowRun.created_at.asc(), WorkflowRun.id.asc())
            .limit(limit)
        )
        return list(result.scalars().all())

    async def acquire_workflow_run_lease(
        self, run_id: str, token: str, *, now: datetime, expires_at: datetime
    ) -> bool:
        """Take the advance lease of a RUNNING run unless a live lease exists; commits."""
        result = await self.session.execute(
            update(WorkflowRun)
            .where(
                WorkflowRun.id == run_id,
                WorkflowRun.status == "running",
                or_(WorkflowRun.lease_token.is_(None), WorkflowRun.lease_expires_at < now),
            )
            .values(lease_token=token, lease_expires_at=expires_at)
            .execution_options(synchronize_session=False)
        )
        await self.session.commit()
        return result.rowcount > 0

    async def release_workflow_run_lease(self, run_id: str, token: str) -> None:
        """Drop the lease only while ``token`` still owns it; commits."""
        await self.session.execute(
            update(WorkflowRun)
            .where(WorkflowRun.id == run_id, WorkflowRun.lease_token == token)
            .values(lease_token=None, lease_expires_at=None)
            .execution_options(synchronize_session=False)
        )
        await self.session.commit()

    async def guard_workflow_run(self, run_id: str, token: str) -> bool:
        """Lock the run row inside the current transaction iff it is RUNNING under ``token``.

        Like ``_guard_export_state``: the no-op UPDATE takes the row write lock, so a
        concurrent cancel either committed first (False, pending changes rolled back) or
        waits for this transaction and then finds a state it no longer matches.
        """
        with self.session.no_autoflush:
            result = await self.session.execute(
                update(WorkflowRun)
                .where(
                    WorkflowRun.id == run_id,
                    WorkflowRun.status == "running",
                    WorkflowRun.lease_token == token,
                )
                .values(lease_token=WorkflowRun.lease_token)
                .execution_options(synchronize_session=False)
            )
        if result.rowcount == 0:
            await self.session.rollback()
            return False
        return True

    async def update_workflow_run_guarded(
        self, run_id: str, token: str, **values: object
    ) -> bool:
        """Conditional run update (RUNNING under ``token``) inside the current transaction."""
        with self.session.no_autoflush:
            result = await self.session.execute(
                update(WorkflowRun)
                .where(
                    WorkflowRun.id == run_id,
                    WorkflowRun.status == "running",
                    WorkflowRun.lease_token == token,
                )
                .values(**values)
                .execution_options(synchronize_session=False)
            )
        if result.rowcount == 0:
            await self.session.rollback()
            return False
        return True

    async def approve_workflow_gate(
        self,
        run_id: str,
        node_execution_id: str,
        *,
        output_refs: dict,
        logs: list[str],
        now: datetime,
    ) -> bool:
        """WAITING_APPROVAL gate -> SUCCEEDED and run waiting_approval -> running, atomically.

        Both conditional UPDATEs must match or nothing is written, so a double approve, an
        approve racing a cancel or an advancer can never resume a run twice.
        """
        gate = await self.session.execute(
            update(NodeExecution)
            .where(
                NodeExecution.id == node_execution_id,
                NodeExecution.run_id == run_id,
                NodeExecution.state == NodeExecutionState.WAITING_APPROVAL,
            )
            .values(
                state=NodeExecutionState.SUCCEEDED,
                ended_at=now,
                output_refs=output_refs,
                logs=logs,
            )
            .execution_options(synchronize_session=False)
        )
        run = await self.session.execute(
            update(WorkflowRun)
            .where(WorkflowRun.id == run_id, WorkflowRun.status == "waiting_approval")
            .values(status="running")
            .execution_options(synchronize_session=False)
        )
        if gate.rowcount == 0 or run.rowcount == 0:
            await self.session.rollback()
            return False
        await self.session.commit()
        self.session.expire_all()
        return True

    async def cancel_workflow_run(
        self, run_id: str, *, cancel_tasks: bool, message: str, now: datetime
    ) -> bool:
        """running|waiting_approval -> canceled in one conditional UPDATE; open nodes canceled."""
        result = await self.session.execute(
            update(WorkflowRun)
            .where(
                WorkflowRun.id == run_id,
                WorkflowRun.status.in_(("running", "waiting_approval")),
            )
            .values(
                status="canceled",
                finished_at=now,
                error_message=message,
                cancel_tasks_requested=cancel_tasks,
            )
            .execution_options(synchronize_session=False)
        )
        if result.rowcount == 0:
            await self.session.rollback()
            return False
        await self.session.execute(
            update(NodeExecution)
            .where(
                NodeExecution.run_id == run_id,
                NodeExecution.state.in_(
                    (
                        NodeExecutionState.RUNNING,
                        NodeExecutionState.BLOCKED,
                        NodeExecutionState.QUEUED,
                        NodeExecutionState.WAITING_APPROVAL,
                    )
                ),
            )
            .values(state=NodeExecutionState.CANCELED, ended_at=now)
            .execution_options(synchronize_session=False)
        )
        await self.session.commit()
        self.session.expire_all()
        return True

    async def upsert_workflow_cache_entry(
        self, cache_key: str, project_id: str, node_type: str, output_refs: dict
    ) -> None:
        """Stage a cache row; replaces an entry of another execution kind (e.g. simulation)."""
        existing = await self.session.get(WorkflowCacheEntry, cache_key)
        if existing is None:
            self.session.add(
                WorkflowCacheEntry(
                    cache_key=cache_key,
                    project_id=project_id,
                    node_type=node_type,
                    output_refs=output_refs,
                )
            )
        elif existing.project_id == project_id:
            existing.node_type = node_type
            existing.output_refs = output_refs

    async def flush_changes(self) -> None:
        """Flush staged rows without committing.

        The models declare ForeignKeys but no relationship(), so the unit of work orders
        INSERTs/DELETEs by mapper name, not by FK dependency. Callers that stage parents
        and children in one transaction flush each dependency level explicitly.
        """
        await self.session.flush()

    def stage_workflow_entity(self, entity: object) -> None:
        self.session.add(entity)

    async def commit_workflow_changes(self) -> None:
        await self.session.commit()

    async def create_project_bundle(
        self,
        project: Project,
        revision: ProjectRevision,
        audit_event: AuditEvent | None = None,
    ) -> Project:
        # No relationship(): flush the parent row before its FK child (see flush_changes).
        self.session.add(project)
        await self.session.flush()
        self.session.add(revision)
        if audit_event is not None:
            self.session.add(audit_event)
        await self.session.commit()
        await self.session.refresh(project)
        return project

    async def list_project_duplicable_content(
        self, project_id: str
    ) -> tuple[list[StoryBibleEntry], list[ScriptRevision], list[SceneRecord], list[ShotRecord]]:
        """Story Bible, script revisions, scenes and shots of one project, in a stable order."""

        async def rows(model: type, *order: object) -> list:
            stmt = select(model).where(model.project_id == project_id).order_by(*order)
            return list((await self.session.execute(stmt)).scalars().all())

        return (
            await rows(StoryBibleEntry, StoryBibleEntry.code_name),
            await rows(ScriptRevision, ScriptRevision.version_number),
            await rows(SceneRecord, SceneRecord.scene_index, SceneRecord.id),
            await rows(ShotRecord, ShotRecord.sequence_index, ShotRecord.id),
        )

    async def list_project_assets_by_ids(self, project_id: str, asset_ids: list[str]) -> list[Asset]:
        """Assets with these ids that belong to ``project_id`` (others are silently absent)."""
        if not asset_ids:
            return []
        stmt = select(Asset).where(Asset.project_id == project_id, Asset.id.in_(asset_ids))
        return list((await self.session.execute(stmt)).scalars().all())

    async def create_project_with_content(
        self,
        project: Project,
        revision: ProjectRevision,
        groups: list[list[object]],
        audit_event: AuditEvent | None = None,
    ) -> Project:
        """Insert a project, its first revision and content rows in one transaction.

        ``groups`` must be in FK dependency order (parents first); each group is flushed
        before the next because the models declare ForeignKeys without relationship().
        """
        self.session.add(project)
        await self.session.flush()
        self.session.add(revision)
        for group in groups:
            self.session.add_all(group)
            await self.session.flush()
        if audit_event is not None:
            self.session.add(audit_event)
        await self.session.commit()
        await self.session.refresh(project)
        return project

    async def list_projects_with_asset_counts(self) -> list[tuple[Project, int, datetime]]:
        """Every project with its asset count and last activity, most recently active first.

        A project row's ``updated_at`` only moves when its own settings change. Its last activity
        is the latest ``updated_at`` of the project or of its shots, Story Bible entries (DNA edits
        included), generation tasks, image jobs and timelines, so "continue where I left off"
        follows the work rather than the settings.
        """
        projects = (
            (
                await self.session.execute(
                    select(Project).order_by(Project.updated_at.desc())
                )
            )
            .scalars()
            .all()
        )
        counts_result = await self.session.execute(
            select(Asset.project_id, func.count(Asset.id)).group_by(Asset.project_id)
        )
        counts = {project_id: count for project_id, count in counts_result.all()}
        activity: dict[str, datetime] = {project.id: project.updated_at for project in projects}
        for model in (
            ShotRecord,
            StoryBibleEntry,
            GenerationTaskRecord,
            ReferenceImageJob,
            TimelineSequenceRecord,
        ):
            latest = await self.session.execute(
                select(model.project_id, func.max(model.updated_at)).group_by(model.project_id)
            )
            for project_id, updated_at in latest.all():
                if project_id in activity and updated_at is not None and updated_at > activity[project_id]:
                    activity[project_id] = updated_at
        rows = [(project, int(counts.get(project.id, 0)), activity[project.id]) for project in projects]
        rows.sort(key=lambda row: row[2], reverse=True)
        return rows

    async def save_project(self, project: Project, audit_event: AuditEvent | None = None) -> Project:
        self.session.add(project)
        if audit_event is not None:
            self.session.add(audit_event)
        await self.session.commit()
        await self.session.refresh(project)
        return project

    async def get_project(self, project_id: str) -> Project | None:
        return await self.session.get(Project, project_id)

    async def list_project_shots(self, project_id: str) -> list[ShotRecord] | None:
        """Return stored shot state without recompiling prompts or committing writes.

        None means the project does not exist; an empty list is a valid empty project.
        """
        if await self.session.get(Project, project_id) is None:
            return None
        result = await self.session.execute(
            select(ShotRecord)
            .where(ShotRecord.project_id == project_id)
            .order_by(ShotRecord.sequence_index.asc())
        )
        return list(result.scalars().all())

    # --- M5 batch rendering and continuity persistence ---

    async def get_shot_take(self, take_id: str) -> ShotTakeRecord | None:
        return await self.session.get(ShotTakeRecord, take_id)

    async def get_generation_task(self, task_id: str) -> GenerationTaskRecord | None:
        return await self.session.get(GenerationTaskRecord, task_id)

    async def list_active_generation_tasks(
        self,
        project_id: str,
        connection_id: str | None = None,
        limit: int | None = None,
    ) -> list[GenerationTaskRecord]:
        stmt = (
            select(GenerationTaskRecord)
            .where(
                GenerationTaskRecord.project_id == project_id,
                GenerationTaskRecord.state.in_(SCHEDULABLE_GENERATION_TASK_STATES),
            )
            .order_by(
                GenerationTaskRecord.priority.desc(),
                GenerationTaskRecord.created_at.asc(),
            )
        )
        if connection_id:
            stmt = stmt.where(GenerationTaskRecord.connection_id == connection_id)
        if limit is not None:
            stmt = stmt.limit(limit)
        result = await self.session.execute(stmt)
        return list(result.scalars().all())

    async def list_ready_frame_chain_shots(self, project_id: str) -> list[ShotRecord]:
        result = await self.session.execute(
            select(ShotRecord).where(
                ShotRecord.project_id == project_id,
                ShotRecord.continuity_mode == "frame_chain",
                ShotRecord.first_frame_asset_id.is_not(None),
                ShotRecord.generation_state == ShotGenerationState.NOT_STARTED,
                # A stale shot that already has a selected take is re-rendered only by an
                # explicit batch launch, never automatically (paid generation).
                ShotRecord.selected_take_id.is_(None),
            )
        )
        return list(result.scalars().all())

    async def list_active_generation_tasks_for_recovery(
        self, limit: int
    ) -> list[GenerationTaskRecord]:
        """Bounded recovery scan: least-recently-updated QUEUED/RUNNING/AWAITING_INPUT tasks first.

        Tasks with a live step chain are touched on every step, so orphaned tasks
        (no scheduled job) bubble to the front and are never starved by the limit.
        """
        result = await self.session.execute(
            select(GenerationTaskRecord)
            .where(GenerationTaskRecord.state.in_(SCHEDULABLE_GENERATION_TASK_STATES))
            .order_by(
                GenerationTaskRecord.updated_at.asc(), GenerationTaskRecord.id.asc()
            )
            .limit(limit)
        )
        return list(result.scalars().all())

    async def list_project_generation_tasks(
        self, project_id: str
    ) -> list[GenerationTaskRecord]:
        result = await self.session.execute(
            select(GenerationTaskRecord)
            .where(GenerationTaskRecord.project_id == project_id)
            .order_by(
                GenerationTaskRecord.created_at.asc(), GenerationTaskRecord.id.asc()
            )
        )
        return list(result.scalars().all())

    async def list_failed_project_shots(self, project_id: str) -> list[ShotRecord]:
        result = await self.session.execute(
            select(ShotRecord).where(
                ShotRecord.project_id == project_id,
                ShotRecord.generation_state == ShotGenerationState.FAILED,
            )
        )
        return list(result.scalars().all())

    async def get_latest_generation_task_for_shot(
        self, shot_id: str
    ) -> GenerationTaskRecord | None:
        result = await self.session.execute(
            select(GenerationTaskRecord)
            .where(GenerationTaskRecord.shot_id == shot_id)
            .order_by(
                GenerationTaskRecord.created_at.desc(), GenerationTaskRecord.id.desc()
            )
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def get_latest_successful_generation_task_for_shot(
        self, shot_id: str
    ) -> GenerationTaskRecord | None:
        result = await self.session.execute(
            select(GenerationTaskRecord)
            .where(
                GenerationTaskRecord.shot_id == shot_id,
                GenerationTaskRecord.state == QueueTaskState.SUCCEEDED,
            )
            .order_by(
                GenerationTaskRecord.created_at.desc(), GenerationTaskRecord.id.desc()
            )
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def create_batch_render_job(
        self, batch_job: BatchRenderJobRecord
    ) -> BatchRenderJobRecord:
        self.session.add(batch_job)
        await self.session.commit()
        return batch_job

    async def save_take_continuity(self, take: ShotTakeRecord) -> ShotTakeRecord:
        self.session.add(take)
        await self.session.commit()
        return take

    async def list_queue_tasks(
        self,
        *,
        project_id: str | None = None,
        connection_id: str | None = None,
        state: QueueTaskState | None = None,
        model_id: str | None = None,
        account_used: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[GenerationTaskRecord]:
        stmt = select(GenerationTaskRecord).order_by(
            GenerationTaskRecord.created_at.desc(),
            GenerationTaskRecord.id.desc(),
        )
        if project_id:
            stmt = stmt.where(GenerationTaskRecord.project_id == project_id)
        if connection_id:
            stmt = stmt.where(GenerationTaskRecord.connection_id == connection_id)
        if state is not None:
            stmt = stmt.where(GenerationTaskRecord.state == state)
        if model_id:
            stmt = stmt.where(GenerationTaskRecord.model_id == model_id)
        if account_used:
            stmt = stmt.where(GenerationTaskRecord.account_used == account_used)
        result = await self.session.execute(stmt.limit(limit).offset(offset))
        return list(result.scalars().all())

    async def count_queue_tasks(
        self,
        *,
        project_id: str | None = None,
        connection_id: str | None = None,
        state: QueueTaskState | None = None,
        model_id: str | None = None,
        account_used: str | None = None,
    ) -> int:
        stmt = select(func.count(GenerationTaskRecord.id))
        if project_id:
            stmt = stmt.where(GenerationTaskRecord.project_id == project_id)
        if connection_id:
            stmt = stmt.where(GenerationTaskRecord.connection_id == connection_id)
        if state is not None:
            stmt = stmt.where(GenerationTaskRecord.state == state)
        if model_id:
            stmt = stmt.where(GenerationTaskRecord.model_id == model_id)
        if account_used:
            stmt = stmt.where(GenerationTaskRecord.account_used == account_used)
        result = await self.session.execute(stmt)
        return int(result.scalar_one())

    async def summarize_queue_tasks(
        self, *, project_id: str | None = None
    ) -> dict[str, int]:
        stmt = select(
            GenerationTaskRecord.state, func.count(GenerationTaskRecord.id)
        ).group_by(GenerationTaskRecord.state)
        if project_id:
            stmt = stmt.where(GenerationTaskRecord.project_id == project_id)
        result = await self.session.execute(stmt)
        by_state = {state.value: int(count) for state, count in result.all()}
        active = sum(
            by_state.get(state.value, 0) for state in SCHEDULABLE_GENERATION_TASK_STATES
        )
        failed = by_state.get(QueueTaskState.FAILED.value, 0) + by_state.get(
            QueueTaskState.POLL_TIMEOUT.value, 0
        )
        return {
            "total_tasks": sum(by_state.values()),
            "active_tasks": active,
            "failed_tasks": failed,
            "awaiting_input_tasks": by_state.get(
                QueueTaskState.AWAITING_INPUT.value, 0
            ),
        }

    async def save_queue_task(
        self,
        task: GenerationTaskRecord,
        *,
        shot: ShotRecord | None = None,
        refresh: bool = False,
    ) -> GenerationTaskRecord:
        self.session.add(task)
        if shot is not None:
            self.session.add(shot)
        await self.session.commit()
        if refresh:
            await self.session.refresh(task)
        return task

    async def list_shot_takes(self, shot_id: str) -> list[ShotTakeRecord]:
        result = await self.session.execute(
            select(ShotTakeRecord)
            .where(ShotTakeRecord.shot_id == shot_id)
            .order_by(ShotTakeRecord.take_number.asc())
        )
        return list(result.scalars().all())

    async def save_selected_take(
        self, shot: ShotRecord, takes: list[ShotTakeRecord]
    ) -> ShotRecord:
        self.session.add(shot)
        self.session.add_all(takes)
        await self.session.commit()
        return shot

    # --- M2 script-to-shot pipeline persistence ---

    async def list_story_bible_entries(self, project_id: str) -> list[StoryBibleEntry]:
        result = await self.session.execute(
            select(StoryBibleEntry).where(StoryBibleEntry.project_id == project_id)
        )
        return list(result.scalars().all())

    async def list_reference_image_jobs(
        self, project_id: str, *, target_kind: str | None = None, limit: int = 100,
        target_id: str | None = None,
    ) -> list[ReferenceImageJob]:
        """Newest first; ``target_id`` narrows to one shot, entry or camera."""
        query = select(ReferenceImageJob).where(ReferenceImageJob.project_id == project_id)
        if target_kind:
            query = query.where(ReferenceImageJob.target_kind == target_kind)
        if target_id:
            query = query.where(ReferenceImageJob.target_id == target_id)
        result = await self.session.execute(
            query.order_by(ReferenceImageJob.created_at.desc(), ReferenceImageJob.id.desc()).limit(limit)
        )
        return list(result.scalars().all())

    async def list_project_asset_ids(self, project_id: str) -> list[str]:
        result = await self.session.execute(
            select(Asset.id).where(Asset.project_id == project_id)
        )
        return list(result.scalars().all())

    async def list_script_revisions(self, project_id: str) -> list[ScriptRevision]:
        result = await self.session.execute(
            select(ScriptRevision)
            .where(ScriptRevision.project_id == project_id)
            .order_by(ScriptRevision.version_number.desc())
        )
        return list(result.scalars().all())

    async def get_script_revision(self, revision_id: str) -> ScriptRevision | None:
        return await self.session.get(ScriptRevision, revision_id)

    async def get_story_bible_entry(
        self, project_id: str, code_name: str
    ) -> StoryBibleEntry | None:
        result = await self.session.execute(
            select(StoryBibleEntry).where(
                StoryBibleEntry.project_id == project_id,
                StoryBibleEntry.code_name == code_name,
            )
        )
        return result.scalar_one_or_none()

    async def lock_story_bible_entry(
        self, project_id: str, *, code_name: str | None = None, entry_id: str | None = None
    ) -> StoryBibleEntry | None:
        """The entry read fresh and locked for this transaction (``FOR UPDATE`` on PostgreSQL;
        SQLite has one writer anyway), so a read-modify-write of its JSON cannot lose another write."""
        query = select(StoryBibleEntry).where(StoryBibleEntry.project_id == project_id)
        query = query.where(StoryBibleEntry.code_name == code_name) if code_name is not None else query.where(
            StoryBibleEntry.id == entry_id
        )
        result = await self.session.execute(
            query.with_for_update().execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def get_scene(self, scene_id: str) -> SceneRecord | None:
        return await self.session.get(SceneRecord, scene_id)

    async def list_project_scenes(self, project_id: str) -> list[SceneRecord]:
        result = await self.session.execute(
            select(SceneRecord)
            .where(SceneRecord.project_id == project_id)
            .order_by(SceneRecord.scene_index.asc(), SceneRecord.id.asc())
        )
        return list(result.scalars().all())

    async def get_shot(self, shot_id: str) -> ShotRecord | None:
        return await self.session.get(ShotRecord, shot_id)

    async def has_project_pipeline_records(
        self, project_id: str, *, include_story_bible: bool = True
    ) -> bool:
        """Return True if the project has any scenes, shots, or (by default) story bible entries."""
        models = (ShotRecord, SceneRecord, StoryBibleEntry) if include_story_bible else (ShotRecord, SceneRecord)
        for model in models:
            res = await self.session.execute(
                select(model.id).where(model.project_id == project_id).limit(1)
            )
            if res.scalar_one_or_none() is not None:
                return True
        return False

    async def delete_project_pipeline_records(
        self, project_id: str, *, keep_story_bible: bool = False
    ) -> None:
        # Preserve the original deletion order for child records and associated constraints.
        await self.session.execute(
            delete(ShotRecord).where(ShotRecord.project_id == project_id)
        )
        await self.session.execute(
            delete(SceneRecord).where(SceneRecord.project_id == project_id)
        )
        if keep_story_bible:
            return
        await self.session.execute(
            delete(StoryBibleEntry).where(StoryBibleEntry.project_id == project_id)
        )

    def stage_pipeline_entity(self, entity: object) -> None:
        self.session.add(entity)

    async def commit_pipeline_changes(self) -> None:
        await self.session.commit()

    async def refresh_pipeline_entity(self, entity: object) -> None:
        await self.session.refresh(entity)

    async def list_project_revisions(self, project_id: str) -> list[ProjectRevision]:
        result = await self.session.execute(
            select(ProjectRevision)
            .where(ProjectRevision.project_id == project_id)
            .order_by(ProjectRevision.revision_number.desc())
        )
        return list(result.scalars().all())

    async def create_connection(
        self, connection: ProviderConnection
    ) -> ProviderConnection:
        self.session.add(connection)
        await self.session.commit()
        await self.session.refresh(connection)
        return connection

    async def list_connections(self) -> list[ProviderConnection]:
        result = await self.session.execute(
            select(ProviderConnection).order_by(ProviderConnection.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_connection(self, connection_id: str) -> ProviderConnection | None:
        return await self.session.get(ProviderConnection, connection_id)

    async def save_connection(
        self, connection: ProviderConnection
    ) -> ProviderConnection:
        self.session.add(connection)
        await self.session.commit()
        await self.session.refresh(connection)
        return connection

    async def get_asset(self, asset_id: str) -> Asset | None:
        return await self.session.get(Asset, asset_id)

    async def find_project_asset_by_sha256(self, project_id: str, sha256: str) -> Asset | None:
        """An asset of the project whose file has this content hash, if any."""
        result = await self.session.execute(
            select(Asset).where(Asset.project_id == project_id, Asset.sha256 == sha256).limit(1)
        )
        return result.scalar_one_or_none()

    async def list_project_assets(
        self, project_id: str, asset_type: str | None, limit: int, offset: int
    ) -> list[Asset]:
        query = select(Asset).where(Asset.project_id == project_id)
        if asset_type is not None:
            query = query.where(Asset.asset_type == asset_type)
        result = await self.session.execute(
            query.order_by(Asset.created_at.desc(), Asset.id.desc()).limit(limit).offset(offset)
        )
        return list(result.scalars().all())

    async def create_asset(self, asset: Asset) -> Asset:
        self.session.add(asset)
        await self.session.commit()
        await self.session.refresh(asset)
        return asset

    async def has_other_asset_with_storage_path(
        self, storage_rel_path: str, asset_id: str
    ) -> bool:
        result = await self.session.execute(
            select(Asset.id)
            .where(Asset.storage_rel_path == storage_rel_path, Asset.id != asset_id)
            .limit(1)
        )
        return result.scalar_one_or_none() is not None

    async def delete_asset(self, asset: Asset) -> None:
        await self.session.delete(asset)
        await self.session.commit()

    # --- M7: connection accounts ---

    async def create_account(self, account: ConnectionAccount) -> ConnectionAccount:
        self.session.add(account)
        await self.session.commit()
        await self.session.refresh(account)
        return account

    async def list_accounts(self, connection_id: str) -> list[ConnectionAccount]:
        result = await self.session.execute(
            select(ConnectionAccount)
            .where(ConnectionAccount.connection_id == connection_id)
            .order_by(
                ConnectionAccount.priority.asc(), ConnectionAccount.created_at.asc()
            )
        )
        return list(result.scalars().all())

    async def list_all_accounts(self) -> list[ConnectionAccount]:
        """M7: all connection accounts (for diagnostics)."""
        result = await self.session.execute(
            select(ConnectionAccount).order_by(ConnectionAccount.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_account(self, account_id: str) -> ConnectionAccount | None:
        return await self.session.get(ConnectionAccount, account_id)

    async def save_account(self, account: ConnectionAccount) -> ConnectionAccount:
        self.session.add(account)
        await self.session.commit()
        await self.session.refresh(account)
        return account

    async def delete_account(self, account: ConnectionAccount) -> None:
        await self.session.delete(account)
        await self.session.commit()

    # --- M7: project backups ---

    async def create_backup_record(self, record: BackupRecord) -> BackupRecord:
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def list_backup_records(self, project_id: str) -> list[BackupRecord]:
        result = await self.session.execute(
            select(BackupRecord)
            .where(BackupRecord.project_id == project_id)
            .order_by(BackupRecord.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_backup_record(self, backup_id: str) -> BackupRecord | None:
        return await self.session.get(BackupRecord, backup_id)

    async def delete_backup_record(self, record: BackupRecord) -> None:
        await self.session.delete(record)
        await self.session.commit()

    async def create_audit_event(self, event: AuditEvent) -> AuditEvent:
        """M7: persist an audit trail entry (ported from PR #9)."""
        self.session.add(event)
        await self.session.commit()
        await self.session.refresh(event)
        return event

    async def list_audit_events(self, limit: int = 100) -> list[AuditEvent]:
        """M7: newest audit events first."""
        result = await self.session.execute(
            select(AuditEvent)
            .order_by(AuditEvent.created_at.desc())
            .limit(max(1, limit))
        )
        return list(result.scalars().all())

    async def create_structured_log(
        self, entry: StructuredLogRecord
    ) -> StructuredLogRecord:
        """M7: persist a structured operational log entry (ported from PR #9)."""
        self.session.add(entry)
        await self.session.commit()
        await self.session.refresh(entry)
        return entry

    async def list_structured_logs(
        self,
        *,
        level: str | None = None,
        event: str | None = None,
        correlation_id: str | None = None,
        project_id: str | None = None,
        limit: int = 100,
    ) -> list[StructuredLogRecord]:
        """M7: newest structured logs first, with optional filters."""
        stmt = select(StructuredLogRecord).order_by(
            StructuredLogRecord.created_at.desc()
        )
        if level:
            stmt = stmt.where(StructuredLogRecord.level == level)
        if event:
            stmt = stmt.where(StructuredLogRecord.event == event)
        if correlation_id:
            stmt = stmt.where(StructuredLogRecord.correlation_id == correlation_id)
        if project_id:
            stmt = stmt.where(StructuredLogRecord.project_id == project_id)
        result = await self.session.execute(stmt.limit(max(1, limit)))
        return list(result.scalars().all())
