"""Advance a workflow run node by node (M3 real execution).

A run executes inline until a node returns ``running`` (it waits for generation tasks or an
export); the ARQ job ``advance_workflow_run`` then re-reads task/export states from the
database and continues, with a 5 -> 30 s backoff, and a recovery cron re-schedules RUNNING
runs nobody is advancing.

Concurrency (same idea as ADR-013): exactly one advancer holds a run's lease
(``workflow_runs.lease_token``, a conditional UPDATE). Every write of an advancer is
guarded by ``status = 'running' AND lease_token = <own token>`` inside its transaction, so a
cancel or a second approve that commits first wins and the advancer's pending node writes
are rolled back. Approve itself is a conditional UPDATE of both the gate and the run.
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from muse_orchestrator.application.batch_service import BatchLaunchService
from muse_orchestrator.application.export_service import ExportJobService
from muse_orchestrator.application.pipeline_service import PipelineService
from muse_orchestrator.application.queue_service import QueueTaskService
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.application.timeline_assembly_service import TimelineAssemblyService
from muse_orchestrator.core.config import SecretRedactor
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import (
    NodeExecution,
    NodeExecutionState,
    ShotRecord,
    WorkflowRun,
)
from muse_orchestrator.services.workflow_dispatch import WorkflowDispatcher, advance_delay_seconds
from muse_orchestrator.services.workflow_engine import WorkflowEngine, WorkflowNodeDef
from muse_orchestrator.services.workflow_executors import (
    KIND_SIMULATION,
    UPSTREAM_SIMULATED,
    ExecutionContext,
    NodeExecutionError,
    NodeOutcome,
    executor_for,
    failed,
)

logger = logging.getLogger(__name__)

# Longer than any inline advancement (batch launch of 50 shots, bounded assemble probes).
RUN_LEASE_SECONDS = 300.0
_CATEGORY_BY_STATUS = {400: "invalid_request", 404: "not_found", 409: "conflict", 422: "validation"}
_DONE_STATES = (NodeExecutionState.SUCCEEDED, NodeExecutionState.SKIPPED)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def application_error_to_node_error(exc: ApplicationError) -> NodeExecutionError:
    category = exc.category or _CATEGORY_BY_STATUS.get(exc.status_code, "invalid_request")
    detail = exc.detail if isinstance(exc.detail, str) else str(exc.detail)
    return NodeExecutionError(category, detail, status_code=exc.status_code)


def new_lease_token() -> str:
    return uuid.uuid4().hex


class LeaseLost(Exception):
    """The run was canceled/finished or another advancer took over; stop without writing."""


class WorkflowRunner:
    def __init__(self, repository: StudioRepository, dispatcher: WorkflowDispatcher) -> None:
        self.repository = repository
        self.dispatcher = dispatcher
        self.pipeline = PipelineService(repository)
        self.batch = BatchLaunchService(repository, self.pipeline)
        self.assembly = TimelineAssemblyService(repository)

    # --- use cases injected into executors ---------------------------------------------

    async def _launch_batch(self, project_id: str, **kwargs: Any) -> dict[str, Any]:
        try:
            result = await self.batch.launch(project_id, **kwargs)
        except ApplicationError as exc:
            raise application_error_to_node_error(exc) from exc
        conn = result.connection
        return {
            "batch_id": result.batch_id,
            "connection_id": conn.id,
            "provider_type": conn.provider_type,
            "live": conn.provider_type != "mock",
            "model_id": result.model_id,
            "only_changed": kwargs.get("only_changed", True),
            "scene_id": kwargs.get("scene_id"),
            "total_shots": result.total_shots,
            "task_ids": list(result.enqueued_task_ids),
            "skipped_shot_ids": list(result.skipped_shot_ids),
            "blocked_shot_ids": list(result.blocked_shot_ids),
            "warnings": [warning["code"] for warning in result.warnings],
            "tasks_to_schedule": list(result.tasks_to_schedule),
        }

    async def _recompile(self, project_id: str) -> tuple[list[ShotRecord], dict[str, str]]:
        try:
            shots, hashes = await self.pipeline.recompile_project_shots_with_prompt_hashes(project_id)
        except ApplicationError as exc:
            raise application_error_to_node_error(exc) from exc
        return shots, {shot_id: value.current for shot_id, value in hashes.items()}

    async def _assemble(self, project_id: str, values: dict[str, Any]) -> dict[str, Any]:
        try:
            return await self.assembly.assemble(project_id, values)
        except ApplicationError as exc:
            raise application_error_to_node_error(exc) from exc

    async def _launch_export(self, project_id: str, **kwargs: Any) -> str:
        try:
            result = await self.assembly.launch_export(project_id, **kwargs)
        except ApplicationError as exc:
            raise application_error_to_node_error(exc) from exc
        return result.job.id

    def _context(self, run: WorkflowRun) -> ExecutionContext:
        return ExecutionContext(
            project_id=run.project_id,
            run_id=run.id,
            run_started_at=run.created_at,
            repository=self.repository,
            launch_batch=self._launch_batch,
            recompile_prompts=self._recompile,
            assemble_timeline=self._assemble,
            launch_export=self._launch_export,
        )

    # --- lease handling ------------------------------------------------------------------

    async def advance_with_lease(self, run_id: str) -> str:
        """Acquire the run lease and advance; ``busy`` when another advancer holds it."""
        token = new_lease_token()
        now = _now()
        acquired = await self.repository.acquire_workflow_run_lease(
            run_id, token, now=now, expires_at=now + timedelta(seconds=RUN_LEASE_SECONDS)
        )
        if not acquired:
            run = await self.repository.refresh_workflow_run(run_id)
            return "busy" if run is not None and run.status == "running" else (run.status if run else "missing")
        return await self.advance_holding_lease(run_id, token)

    async def advance_holding_lease(self, run_id: str, token: str) -> str:
        try:
            return await self._advance(run_id, token)
        except LeaseLost:
            run = await self.repository.refresh_workflow_run(run_id)
            return run.status if run is not None else "missing"
        finally:
            try:
                await self.repository.release_workflow_run_lease(run_id, token)
            except Exception as exc:  # noqa: BLE001 - the lease expires on its own
                logger.warning("Could not release lease of workflow run %s (%s)", run_id, type(exc).__name__)
                await self.repository.rollback()

    async def _commit_guarded(self, run_id: str, token: str, **run_values: Any) -> None:
        if run_values:
            ok = await self.repository.update_workflow_run_guarded(run_id, token, **run_values)
        else:
            ok = await self.repository.guard_workflow_run(run_id, token)
        if not ok:
            raise LeaseLost(run_id)
        await self.repository.commit_workflow_changes()

    # --- main loop -----------------------------------------------------------------------

    async def _advance(self, run_id: str, token: str) -> str:
        repository = self.repository
        run = await repository.refresh_workflow_run(run_id)
        if run is None or run.status != "running" or run.lease_token != token:
            raise LeaseLost(run_id)
        version = await repository.get_workflow_version(run.workflow_id, run.workflow_version)
        if version is None:
            await self._commit_guarded(
                run_id, token, status="failed", finished_at=_now(),
                error_message="The workflow version of this run no longer exists.",
            )
            return "failed"
        nodes_def, edges_def = WorkflowEngine.parse_graph_json(version.nodes_json, version.edges_json)
        node_map = {node.node_id: node for node in nodes_def}
        plan = [nid for nid in run.execution_plan_order if nid in node_map]
        force_rerun = bool((run.confirmation_json or {}).get("force_rerun"))
        ctx = self._context(run)
        outputs: dict[str, dict[str, Any]] = {}

        for nid in plan:
            records = await self._records(run_id)
            ne = records.get(nid)
            if ne is None:
                continue
            node = node_map[nid]
            if ne.state in _DONE_STATES:
                outputs[nid] = dict(ne.output_refs or {})
                continue
            if ne.state == NodeExecutionState.WAITING_APPROVAL:
                await self._pause_remaining(records, plan, nid, f"Blocked waiting for ManualApproval gate '{nid}'.")
                await self._commit_guarded(run_id, token, status="waiting_approval")
                return "waiting_approval"
            if ne.state in (NodeExecutionState.FAILED, NodeExecutionState.CANCELED):
                await self._commit_guarded(
                    run_id, token, status="failed", finished_at=_now(),
                    error_message=f"Node '{nid}' did not complete.",
                )
                return "failed"

            executor = executor_for(node.node_type)
            if ne.state == NodeExecutionState.RUNNING:
                outcome = await self._safe(executor.poll(ctx, node, dict(ne.output_refs or {})), node)
            else:
                blocked = await self._upstream_simulated(run, node, nid, edges_def, node_map, outputs)
                if executor.kind == "real" and blocked:
                    outcome = failed(
                        UPSTREAM_SIMULATED,
                        f"Upstream node(s) {', '.join(blocked)} only have simulated output; a real "
                        f"{node.node_type} never runs on placeholder data.",
                    )
                else:
                    if await self._try_cache(run, ne, node, force_rerun):
                        outputs[nid] = dict(ne.output_refs or {})
                        await self._commit_guarded(run_id, token)
                        continue
                    if executor.kind == "gate":
                        ne.state = NodeExecutionState.WAITING_APPROVAL
                        ne.started_at = _now()
                        ne.logs = ["Paused at ManualApproval gate. Waiting for operator approval."]
                        await self._pause_remaining(records, plan, nid, f"Blocked waiting for ManualApproval gate '{nid}'.")
                        await self._commit_guarded(run_id, token, status="waiting_approval")
                        return "waiting_approval"
                    if executor.spends_quota:
                        # Re-check right before spending: a cancel that committed wins.
                        await self._commit_guarded(run_id, token)
                    inputs = await self._inputs(run, nid, edges_def, outputs)
                    started = _now()
                    outcome = await self._safe(executor.start(ctx, node, inputs), node)
                    records = await self._records(run_id)
                    ne = records[nid]
                    ne.started_at = started

            status = await self._apply_outcome(run, token, ne, node, outcome, records, plan)
            if status == "continue":
                outputs[nid] = dict(outcome.output)
                continue
            return status

        await self._commit_guarded(run_id, token, status="succeeded", finished_at=_now(), error_message=None)
        return "succeeded"

    async def _safe(self, coro: Any, node: WorkflowNodeDef) -> NodeOutcome:
        try:
            return await coro
        except NodeExecutionError as exc:
            return failed(exc.category, exc.message)
        except Exception as exc:  # noqa: BLE001 - a broken executor fails its node, never the worker
            logger.exception("Workflow executor %s crashed", node.node_type)
            await self.repository.rollback()
            return failed("executor_error", f"{node.node_type} executor error ({type(exc).__name__}).")

    async def _records(self, run_id: str) -> dict[str, NodeExecution]:
        return {ne.node_id: ne for ne in await self.repository.refresh_node_executions(run_id)}

    async def _upstream_simulated(
        self,
        run: WorkflowRun,
        node: WorkflowNodeDef,
        nid: str,
        edges_def: list[Any],
        node_map: dict[str, WorkflowNodeDef],
        outputs: dict[str, dict[str, Any]],
    ) -> list[str]:
        blocked: list[str] = []
        for ancestor in sorted(WorkflowEngine.get_ancestors(nid, edges_def)):
            if executor_for(node_map[ancestor].node_type).kind == "simulated":
                blocked.append(ancestor)
                continue
            output = outputs.get(ancestor)
            if output is None:
                output = await self.repository.get_latest_completed_node_output(
                    run.workflow_id, run.workflow_version, ancestor
                )
            if output and output.get("execution_kind") == KIND_SIMULATION:
                blocked.append(ancestor)
        return blocked

    async def _inputs(
        self, run: WorkflowRun, nid: str, edges_def: list[Any], outputs: dict[str, dict[str, Any]]
    ) -> dict[str, dict[str, Any]]:
        inputs: dict[str, dict[str, Any]] = {}
        for edge in edges_def:
            if edge.target_node_id != nid:
                continue
            output = outputs.get(edge.source_node_id)
            if output is None:
                output = await self.repository.get_latest_completed_node_output(
                    run.workflow_id, run.workflow_version, edge.source_node_id
                )
            inputs[edge.target_port] = dict(output or {})
        return inputs

    async def _try_cache(
        self, run: WorkflowRun, ne: NodeExecution, node: WorkflowNodeDef, force_rerun: bool
    ) -> bool:
        """Serve a cacheable node from a trusted entry of an accepted execution kind.

        Real nodes accept only ``deterministic`` entries (never ``simulation``); simulated
        nodes only ``simulation`` ones; spending/async/write nodes are never cached.
        """
        executor = executor_for(node.node_type)
        if force_rerun or not executor.cacheable:
            return False
        cached = await self.repository.get_workflow_cache_entry(ne.cache_key)
        if cached is None or cached.project_id != run.project_id:
            return False
        kind = (cached.output_refs or {}).get("execution_kind")
        if kind not in executor.accepted_cache_kinds:
            return False
        now = _now()
        label = "simulated" if kind == KIND_SIMULATION else "verified"
        ne.state = NodeExecutionState.SKIPPED
        ne.cache_hit = True
        ne.output_refs = dict(cached.output_refs)
        ne.logs = [f"Cache hit ({ne.cache_key[:10]}): reused {label} output."]
        ne.started_at = now
        ne.ended_at = now
        return True

    async def _pause_remaining(
        self, records: dict[str, NodeExecution], plan: list[str], after: str, reason: str
    ) -> None:
        reached = False
        for nid in plan:
            if nid == after:
                reached = True
                continue
            ne = records.get(nid)
            if reached and ne is not None and ne.state == NodeExecutionState.BLOCKED:
                ne.logs = [reason]

    async def _apply_outcome(
        self,
        run: WorkflowRun,
        token: str,
        ne: NodeExecution,
        node: WorkflowNodeDef,
        outcome: NodeOutcome,
        records: dict[str, NodeExecution],
        plan: list[str],
    ) -> str:
        run_id = run.id
        now = _now()
        ne.output_refs = dict(outcome.output)
        ne.logs = list(ne.logs or [])[-20:] + outcome.logs if ne.state == NodeExecutionState.RUNNING else list(outcome.logs)
        if ne.started_at is None:
            ne.started_at = now
        unscheduled_note: str | None = None
        try:
            if outcome.state == "succeeded":
                ne.state = NodeExecutionState.SUCCEEDED
                ne.ended_at = now
                ne.error_category = None
                if executor_for(node.node_type).cacheable:
                    await self.repository.upsert_workflow_cache_entry(
                        ne.cache_key, run.project_id, node.node_type, dict(outcome.output)
                    )
                await self._commit_guarded(run_id, token)
                result = "continue"
            elif outcome.state == "running":
                ne.state = NodeExecutionState.RUNNING
                await self._pause_remaining(records, plan, ne.node_id, f"Waiting for upstream node '{ne.node_id}'.")
                fresh = await self.repository.refresh_workflow_run(run_id)
                poll_count = (fresh.poll_count if fresh else run.poll_count) + 1
                await self._commit_guarded(run_id, token, poll_count=poll_count)
                await self.dispatcher.schedule_advance(run_id, poll_count, advance_delay_seconds(poll_count - 1))
                result = "running"
            else:
                ne.state = NodeExecutionState.FAILED
                ne.ended_at = now
                ne.error_category = outcome.error_category
                await self._pause_remaining(records, plan, ne.node_id, f"Not run: upstream node '{ne.node_id}' failed.")
                await self._commit_guarded(
                    run_id, token, status="failed", finished_at=now,
                    error_message=SecretRedactor.redact_text(
                        f"Node '{ne.node_id}' failed ({outcome.error_category}): {outcome.error_message or ''}"
                    )[:1000],
                )
                result = "failed"
        except LeaseLost:
            await self._handle_lost_race(run_id, ne.id, outcome)
            raise
        unscheduled = await self.dispatcher.schedule_generation_tasks(outcome.generation_tasks)
        for export_id in outcome.export_ids:
            if not await self.dispatcher.schedule_export(export_id):
                unscheduled += 1
        if unscheduled:
            unscheduled_note = (
                f"{unscheduled} item(s) are saved but could not be scheduled now; background "
                "recovery dispatches them once Redis is reachable."
            )
            await self._append_log(ne.id, unscheduled_note)
        return result

    async def _append_log(self, node_execution_id: str, line: str) -> None:
        ne = await self.repository.get_node_execution(node_execution_id)
        if ne is not None:
            ne.logs = list(ne.logs or []) + [line]
            await self.repository.commit_workflow_changes()

    async def _handle_lost_race(self, run_id: str, node_execution_id: str, outcome: NodeOutcome) -> None:
        """The run was canceled (or taken over) after the node started side effects.

        Work already committed by the use case is real: record it on the node so a
        ``cancel_tasks`` request can find it, and cancel it now when that was requested.
        """
        if not (outcome.generation_tasks or outcome.export_ids):
            return
        run = await self.repository.refresh_workflow_run(run_id)
        ne = await self.repository.get_node_execution(node_execution_id)
        if run is not None and run.status == "canceled" and ne is not None:
            ne.output_refs = dict(outcome.output)
            ne.state = NodeExecutionState.CANCELED
            ne.logs = list(outcome.logs) + ["Run was canceled while this node was starting."]
            await self.repository.commit_workflow_changes()
            if run.cancel_tasks_requested:
                await cancel_started_work(
                    self.repository,
                    run.project_id,
                    [task.id for task in outcome.generation_tasks],
                    outcome.export_ids,
                )
                return
        await self.dispatcher.schedule_generation_tasks(outcome.generation_tasks)
        for export_id in outcome.export_ids:
            await self.dispatcher.schedule_export(export_id)


async def cancel_started_work(
    repository: StudioRepository, project_id: str, task_ids: list[str], export_ids: list[str]
) -> dict[str, list[str]]:
    """Cancel generation tasks/exports a run started through the existing cancel use cases."""
    canceled: list[str] = []
    finished: list[str] = []
    queue = QueueTaskService(repository)
    for task_id in task_ids:
        try:
            await queue.cancel_task(task_id)
            canceled.append(task_id)
        except ApplicationError:
            finished.append(task_id)  # already terminal (409) or gone (404)
    exports = ExportJobService(repository)
    for export_id in export_ids:
        try:
            job = await exports.cancel_export(project_id, export_id)
        except ApplicationError:
            finished.append(export_id)
            continue
        canceled.append(job.id)
    return {"canceled": canceled, "already_finished": finished}
