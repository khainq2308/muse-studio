"""M3 workflow canvas use cases: graph versions, runs (real and simulated nodes), approval
gates, quota confirmation, run history and cancellation.

Node execution itself lives in ``application/workflow_runner.py`` (advancement, lease,
guarded writes) and ``services/workflow_executors.py`` (one executor per node type).
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.attributes import set_committed_value

from muse_orchestrator.application.batch_service import BatchLaunchService
from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.application.workflow_runner import (
    RUN_LEASE_SECONDS,
    WorkflowRunner,
    cancel_started_work,
    new_lease_token,
)
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import (
    NodeExecution,
    NodeExecutionState,
    WorkflowDefinition,
    WorkflowRun,
    WorkflowVersion,
)
from muse_orchestrator.services.workflow_dispatch import WorkflowDispatcher
from muse_orchestrator.services.workflow_engine import (
    WorkflowEngine,
    WorkflowNodeDef,
    WorkflowValidationError,
)
from muse_orchestrator.services.workflow_executors import (
    INVALID_NODE_CONFIG,
    KIND_APPROVAL,
    WORKFLOW_MAX_SHOTS_PER_RUN,
    NodeExecutionError,
    VideoGenerateConfig,
    compute_external_input_hashes,
    executor_for,
    node_type_catalog,
    parse_config,
    sha256_json,
)

QUOTA_CONFIRMATION_REQUIRED = "quota_confirmation_required"
QUOTA_CONFIRMATION_STALE = "quota_confirmation_stale"
RUN_ALREADY_FINISHED = "workflow_run_already_finished"
RUN_CANCELED_MESSAGE = "Workflow run was canceled by the operator."
MAX_RUN_HISTORY = 100


def _now() -> datetime:
    return datetime.now(timezone.utc)


def execution_mode_for(node_types: list[str]) -> str:
    """``simulation`` when every non-gate node is simulated, ``real`` when none is."""
    kinds = {executor_for(node_type).kind for node_type in node_types} - {"gate"}
    if kinds == {"simulated"}:
        return "simulation"
    if "simulated" in kinds:
        return "mixed"
    return "real"


def serialize_node_execution(ne: NodeExecution) -> dict[str, Any]:
    return {
        "node_id": ne.node_id,
        "node_type": ne.node_type,
        "state": ne.state.value,
        "cache_key": ne.cache_key,
        "cache_hit": bool(ne.cache_hit),
        "logs": list(ne.logs or []),
        "output_refs": dict(ne.output_refs or {}),
        "error_category": ne.error_category,
        "started_at": ne.started_at,
        "ended_at": ne.ended_at,
    }


class WorkflowService:
    def __init__(
        self, repository: StudioRepository, dispatcher: WorkflowDispatcher | None = None
    ) -> None:
        self.repository = repository
        self.dispatcher = dispatcher or WorkflowDispatcher(None)

    # --- graph persistence ---------------------------------------------------------------

    async def _require_workflow(self, project_id: str, workflow_id: str) -> WorkflowDefinition:
        wf = await self.repository.get_workflow_definition(workflow_id)
        if not wf or wf.project_id != project_id:
            raise ApplicationError(404, "Workflow không tồn tại.")
        return wf

    async def _serialize_workflow(self, project_id: str, wf: WorkflowDefinition) -> dict[str, Any]:
        ver = await self.repository.get_workflow_version(wf.id, wf.current_version)
        if ver is None:
            raise ApplicationError(404, "Workflow version không tồn tại.")
        _, _, order, cache_keys = await self._plan(project_id, ver.nodes_json, ver.edges_json)
        return {
            "id": wf.id,
            "project_id": wf.project_id,
            "name": wf.name,
            "current_version": ver.version_number,
            "execution_order": order,
            "cache_keys": cache_keys,
            "nodes": ver.nodes_json,
            "edges": ver.edges_json,
            "ui_layout": ver.ui_layout_json,
        }

    async def get_latest_workflow(self, project_id: str) -> dict[str, Any]:
        if await self.repository.get_project(project_id) is None:
            raise ApplicationError(404, "Project không tồn tại.")
        wf = await self.repository.get_latest_project_workflow(project_id)
        if wf is None:
            raise ApplicationError(404, "Project chưa có Workflow nào.")
        return await self._serialize_workflow(project_id, wf)

    async def get_workflow(self, project_id: str, workflow_id: str) -> dict[str, Any]:
        wf = await self._require_workflow(project_id, workflow_id)
        return await self._serialize_workflow(project_id, wf)

    async def external_input_hashes(self, project_id: str) -> dict[str, str]:
        """Content hashes of project data read by the external-input node types."""
        return await compute_external_input_hashes(self.repository, project_id)

    async def _plan(
        self,
        project_id: str,
        nodes_json: list[dict[str, Any]],
        edges_json: list[dict[str, Any]],
    ) -> tuple[list[WorkflowNodeDef], list[Any], list[str], dict[str, str]]:
        try:
            nodes_def, edges_def = WorkflowEngine.parse_graph_json(nodes_json, edges_json)
            order, cache_keys = WorkflowEngine.validate_and_plan(
                nodes_def,
                edges_def,
                cache_scope=project_id,
                external_input_hashes=await self.external_input_hashes(project_id),
            )
        except WorkflowValidationError as exc:
            raise ApplicationError(422, str(exc), category="validation") from exc
        return nodes_def, edges_def, order, cache_keys

    async def create_workflow(self, project_id: str, values: dict[str, Any]) -> dict[str, Any]:
        if await self.repository.get_project(project_id) is None:
            raise ApplicationError(404, "Project không tồn tại.")
        template = values.get("template") or "m3_default"
        if values["use_default_m3_template"] and not values["nodes"]:
            if template == "production_v1":
                nodes_json, edges_json, ui_layout = WorkflowEngine.build_production_v1_template()
            else:
                nodes_json, edges_json, ui_layout = WorkflowEngine.build_m3_default_template()
        else:
            nodes_json, edges_json, ui_layout = values["nodes"], values["edges"], values["ui_layout"]
        _, _, order, cache_keys = await self._plan(project_id, nodes_json, edges_json)

        wf = WorkflowDefinition(
            id=f"wf_{uuid.uuid4().hex[:10]}",
            project_id=project_id,
            name=values["name"],
            description=values["description"],
            current_version=1,
        )
        ver = WorkflowVersion(
            id=f"wfv_{uuid.uuid4().hex[:10]}",
            workflow_id=wf.id,
            version_number=1,
            schema_version="1.0",
            nodes_json=nodes_json,
            edges_json=edges_json,
            ui_layout_json=ui_layout,
        )
        # No relationship(): persist the workflow before its FK child version.
        self.repository.stage_workflow_entity(wf)
        await self.repository.flush_changes()
        self.repository.stage_workflow_entity(ver)
        await self.repository.commit_workflow_changes()
        return {
            "id": wf.id,
            "project_id": project_id,
            "name": wf.name,
            "current_version": 1,
            "execution_order": order,
            "cache_keys": cache_keys,
            "nodes": nodes_json,
            "edges": edges_json,
            "ui_layout": ui_layout,
        }

    async def update_graph(
        self, project_id: str, workflow_id: str, values: dict[str, Any]
    ) -> dict[str, Any]:
        wf = await self._require_workflow(project_id, workflow_id)
        _, _, order, cache_keys = await self._plan(project_id, values["nodes"], values["edges"])
        try:
            # Atomic allocation: concurrent saves serialise on the row update and each
            # receives a distinct version number (no read-modify-write race).
            new_version = await self.repository.increment_workflow_version(workflow_id)
            set_committed_value(wf, "current_version", new_version)
            self.repository.stage_workflow_entity(
                WorkflowVersion(
                    id=f"wfv_{uuid.uuid4().hex[:10]}",
                    workflow_id=workflow_id,
                    version_number=new_version,
                    schema_version="1.0",
                    nodes_json=values["nodes"],
                    edges_json=values["edges"],
                    ui_layout_json=values["ui_layout"],
                )
            )
            await self.repository.commit_workflow_changes()
        except IntegrityError as exc:
            await self.repository.rollback()
            raise ApplicationError(
                409,
                "The workflow graph was saved concurrently; reload and retry.",
                category="conflict",
                retryable=True,
            ) from exc
        return {
            "id": workflow_id,
            "current_version": new_version,
            "execution_order": order,
            "cache_keys": cache_keys,
        }

    async def save_layout(
        self, project_id: str, workflow_id: str, ui_layout: dict[str, Any]
    ) -> dict[str, Any]:
        wf = await self._require_workflow(project_id, workflow_id)
        ver = await self.repository.get_workflow_version(workflow_id, wf.current_version)
        if ver is None:
            raise ApplicationError(404, "Workflow version không tồn tại.")
        ver.ui_layout_json = ui_layout
        wf.updated_at = _now()
        await self.repository.commit_workflow_changes()
        return {
            "workflow_id": workflow_id,
            "version_number": ver.version_number,
            "ui_layout_saved": True,
        }

    # --- planning and quota confirmation -----------------------------------------------

    async def _resolve_run_plan(
        self, project_id: str, workflow_id: str, values: dict[str, Any]
    ) -> dict[str, Any]:
        wf = await self._require_workflow(project_id, workflow_id)
        ver = await self.repository.get_workflow_version(workflow_id, wf.current_version)
        if ver is None:
            raise ApplicationError(404, "Workflow version không tồn tại.")
        nodes_def, edges_def, full_order, cache_keys = await self._plan(
            project_id, ver.nodes_json, ver.edges_json
        )
        node_map = {n.node_id: n for n in nodes_def}
        run_mode = values["run_mode"]
        start_node_id = values.get("start_node_id")
        if run_mode in ("from_here", "downstream") and start_node_id:
            if start_node_id not in node_map:
                raise ApplicationError(400, f"start_node_id '{start_node_id}' không tồn tại.")
            # A partial run skips upstream nodes, so it must not bypass their approval
            # gates: each upstream ManualApproval needs a prior approval on this version.
            missing = [
                nid
                for nid in sorted(WorkflowEngine.get_ancestors(start_node_id, edges_def))
                if node_map[nid].node_type == "ManualApproval"
                and not await self.repository.has_approved_workflow_gate(
                    workflow_id, ver.version_number, nid
                )
            ]
            if missing:
                raise ApplicationError(
                    409,
                    "Upstream ManualApproval gate(s) have not been approved for workflow "
                    f"version {ver.version_number}: {', '.join(missing)}. Run the workflow "
                    "and approve them first.",
                )
            plan_order = WorkflowEngine.get_downstream_subplan(start_node_id, full_order, edges_def)
        else:
            plan_order = full_order
        return {
            "workflow": wf,
            "version": ver,
            "node_map": node_map,
            "plan_order": plan_order,
            "cache_keys": cache_keys,
            "run_mode": run_mode,
            "start_node_id": start_node_id if run_mode in ("from_here", "downstream") else None,
        }

    async def _spending_entry(self, project_id: str, node: WorkflowNodeDef) -> dict[str, Any]:
        """Validate a spending node exactly like its executor will (ADR-012/ADR-014)."""
        try:
            config = parse_config(VideoGenerateConfig, node)
        except NodeExecutionError as exc:
            raise ApplicationError(422, exc.message, category=INVALID_NODE_CONFIG) from exc
        batch = BatchLaunchService(self.repository)
        choice = await batch.resolve_connection_and_model(config.connection_id, config.model_id)
        await batch.validate_scene(project_id, config.scene_id)
        shots = await self.repository.list_project_shots(project_id) or []
        target_ids = [s.id for s in shots if config.scene_id is None or s.scene_id == config.scene_id]
        conn = choice.connection
        return {
            "node_id": node.node_id,
            "node_type": node.node_type,
            "connection_id": conn.id,
            "connection_name": conn.name,
            "provider_type": conn.provider_type,
            "live": conn.provider_type != "mock",
            "model_id": choice.model_id,
            "only_changed": config.only_changed,
            "scene_id": config.scene_id,
            "shot_count": len(target_ids),
            "shot_cap": WORKFLOW_MAX_SHOTS_PER_RUN,
            "_target_shots_hash": sha256_json(target_ids),
        }

    async def _preflight_from_plan(self, project_id: str, plan: dict[str, Any], force_rerun: bool) -> dict[str, Any]:
        node_map: dict[str, WorkflowNodeDef] = plan["node_map"]
        spending: list[dict[str, Any]] = []
        for nid in plan["plan_order"]:
            if executor_for(node_map[nid].node_type).spends_quota:
                spending.append(await self._spending_entry(project_id, node_map[nid]))
        token = sha256_json(
            {
                "workflow_id": plan["workflow"].id,
                "version": plan["version"].version_number,
                "run_mode": plan["run_mode"],
                "start_node_id": plan["start_node_id"],
                "plan": plan["plan_order"],
                "force_rerun": force_rerun,
                "spending": spending,
            }
        )
        public = [{k: v for k, v in entry.items() if not k.startswith("_")} for entry in spending]
        return {
            "workflow_id": plan["workflow"].id,
            "workflow_version": plan["version"].version_number,
            "run_mode": plan["run_mode"],
            "start_node_id": plan["start_node_id"],
            "execution_plan_order": plan["plan_order"],
            "execution_mode": execution_mode_for([node_map[nid].node_type for nid in plan["plan_order"]]),
            "spends_quota": any(entry["live"] for entry in public),
            "spending_nodes": public,
            "quota_confirmation": token,
        }

    async def preflight(self, project_id: str, workflow_id: str, values: dict[str, Any]) -> dict[str, Any]:
        """What a run would spend: provider/mock-live/connection/model/shot count per node."""
        plan = await self._resolve_run_plan(project_id, workflow_id, values)
        return await self._preflight_from_plan(project_id, plan, bool(values.get("force_rerun")))

    # --- runs ------------------------------------------------------------------------------

    async def execute(self, project_id: str, workflow_id: str, values: dict[str, Any]) -> dict[str, Any]:
        plan = await self._resolve_run_plan(project_id, workflow_id, values)
        wf, ver = plan["workflow"], plan["version"]
        plan_order: list[str] = plan["plan_order"]
        cache_keys: dict[str, str] = plan["cache_keys"]
        node_map: dict[str, WorkflowNodeDef] = plan["node_map"]
        run_mode = plan["run_mode"]
        run_id = f"run_{uuid.uuid4().hex[:10]}"

        if run_mode == "dry_run":
            # Planning only: never executes a node and never spends quota.
            now = _now()
            self.repository.stage_workflow_entity(
                WorkflowRun(
                    id=run_id,
                    project_id=project_id,
                    workflow_id=workflow_id,
                    workflow_version=ver.version_number,
                    run_mode=run_mode,
                    status="succeeded",
                    execution_plan_order=plan_order,
                    finished_at=now,
                )
            )
            await self.repository.commit_workflow_changes()
            return {
                "run_id": run_id,
                "run_mode": "dry_run",
                "status": "succeeded",
                "execution_mode": "planning_only",
                "execution_plan_order": plan_order,
                "cache_keys": {nid: cache_keys[nid] for nid in plan_order},
            }

        confirmation = values.get("quota_confirmation")
        if not confirmation:
            raise ApplicationError(
                409,
                "Running this workflow requires a quota confirmation: call "
                "POST .../runs/preflight, show the operator what will be spent and send its "
                "quota_confirmation with the run request.",
                category=QUOTA_CONFIRMATION_REQUIRED,
                retryable=False,
            )
        force_rerun = bool(values.get("force_rerun"))
        preflight = await self._preflight_from_plan(project_id, plan, force_rerun)
        if confirmation != preflight["quota_confirmation"]:
            raise ApplicationError(
                409,
                "The workflow, its spending nodes or the targeted shots changed since the "
                "preflight; run the preflight again and re-confirm.",
                category=QUOTA_CONFIRMATION_STALE,
                retryable=True,
            )

        token = new_lease_token()
        now = _now()
        run = WorkflowRun(
            id=run_id,
            project_id=project_id,
            workflow_id=workflow_id,
            workflow_version=ver.version_number,
            run_mode=run_mode,
            status="running",
            execution_plan_order=plan_order,
            confirmation_json={
                "quota_confirmation": confirmation,
                "spending_nodes": preflight["spending_nodes"],
                "force_rerun": force_rerun,
            },
            poll_count=0,
            lease_token=token,
            lease_expires_at=now + timedelta(seconds=RUN_LEASE_SECONDS),
            cancel_tasks_requested=False,
        )
        self.repository.stage_workflow_entity(run)
        # Node executions reference the run by FK without an ORM relationship, so the unit
        # of work cannot order the INSERTs; persist the run row first.
        await self.repository.flush_changes()
        for nid in plan_order:
            self.repository.stage_workflow_entity(
                NodeExecution(
                    id=f"nexec_{uuid.uuid4().hex[:10]}",
                    run_id=run_id,
                    node_id=nid,
                    node_type=node_map[nid].node_type,
                    state=NodeExecutionState.BLOCKED,
                    cache_key=cache_keys[nid],
                    cache_hit=False,
                    input_snapshot=node_map[nid].config,
                    output_refs={},
                    logs=[],
                )
            )
        await self.repository.commit_workflow_changes()
        _ = wf  # workflow ownership already checked by _resolve_run_plan

        await WorkflowRunner(self.repository, self.dispatcher).advance_holding_lease(run_id, token)
        return await self._run_detail(run_id)

    async def _require_run(self, project_id: str, workflow_id: str, run_id: str) -> WorkflowRun:
        await self._require_workflow(project_id, workflow_id)
        run = await self.repository.refresh_workflow_run(run_id)
        if not run or run.workflow_id != workflow_id or run.project_id != project_id:
            raise ApplicationError(404, "Workflow run không tồn tại.")
        return run

    async def _run_detail(self, run_id: str) -> dict[str, Any]:
        run = await self.repository.refresh_workflow_run(run_id)
        if run is None:
            raise ApplicationError(404, "Workflow run không tồn tại.")
        records = {ne.node_id: ne for ne in await self.repository.refresh_node_executions(run_id)}
        ordered = [records[nid] for nid in run.execution_plan_order if nid in records]
        mode = (
            "planning_only"
            if run.run_mode == "dry_run"
            else execution_mode_for([ne.node_type for ne in ordered])
        )
        return {
            "run_id": run.id,
            "workflow_id": run.workflow_id,
            "workflow_version": run.workflow_version,
            "run_mode": run.run_mode,
            "status": run.status,
            "execution_mode": mode,
            "execution_plan_order": list(run.execution_plan_order),
            "error_message": run.error_message,
            "created_at": run.created_at,
            "finished_at": run.finished_at,
            "spending_nodes": list((run.confirmation_json or {}).get("spending_nodes") or []),
            "node_executions": [serialize_node_execution(ne) for ne in ordered],
        }

    async def get_run(self, project_id: str, workflow_id: str, run_id: str) -> dict[str, Any]:
        await self._require_run(project_id, workflow_id, run_id)
        return await self._run_detail(run_id)

    async def list_runs(self, project_id: str, workflow_id: str, limit: int) -> list[dict[str, Any]]:
        await self._require_workflow(project_id, workflow_id)
        runs = await self.repository.list_workflow_runs(workflow_id, limit=max(1, min(limit, MAX_RUN_HISTORY)))
        by_run: dict[str, list[NodeExecution]] = {}
        for ne in await self.repository.list_node_executions_for_runs([run.id for run in runs]):
            by_run.setdefault(ne.run_id, []).append(ne)
        items: list[dict[str, Any]] = []
        for run in runs:
            nodes = by_run.get(run.id, [])
            counts: dict[str, int] = {}
            for ne in nodes:
                counts[ne.state.value] = counts.get(ne.state.value, 0) + 1
            items.append(
                {
                    "run_id": run.id,
                    "workflow_version": run.workflow_version,
                    "run_mode": run.run_mode,
                    "status": run.status,
                    "execution_mode": (
                        "planning_only"
                        if run.run_mode == "dry_run"
                        else execution_mode_for([ne.node_type for ne in nodes])
                    ),
                    "error_message": run.error_message,
                    "created_at": run.created_at,
                    "finished_at": run.finished_at,
                    "node_state_counts": counts,
                }
            )
        return items

    async def approve_gate(
        self, project_id: str, workflow_id: str, run_id: str, node_id: str, actor: str
    ) -> dict[str, Any]:
        """Approve a ManualApproval gate and resume until the next gate / waiting node."""
        await self._require_run(project_id, workflow_id, run_id)
        records = {ne.node_id: ne for ne in await self.repository.refresh_node_executions(run_id)}
        target = records.get(node_id)
        if not target:
            raise ApplicationError(404, "Node không tồn tại trong workflow run này.")
        if target.state != NodeExecutionState.WAITING_APPROVAL:
            raise ApplicationError(409, "Node này không ở trạng thái waiting_approval.")
        run = await self.repository.refresh_workflow_run(run_id)
        pending_spend = [
            ne.node_id
            for ne in records.values()
            if ne.state == NodeExecutionState.BLOCKED and executor_for(ne.node_type).spends_quota
        ]
        if pending_spend and run is not None and not run.confirmation_json:
            # A run started before quota confirmation existed never confirmed what it spends.
            raise ApplicationError(
                409,
                "This run was started without a quota confirmation and would spend quota at "
                f"{', '.join(pending_spend)}; start a new confirmed run instead.",
                category=QUOTA_CONFIRMATION_REQUIRED,
                retryable=False,
            )
        now = _now()
        approved = await self.repository.approve_workflow_gate(
            run_id,
            target.id,
            output_refs={
                "approved_by": actor,
                "approved_at": now.isoformat(),
                "status": "approved",
                "execution_kind": KIND_APPROVAL,
            },
            logs=list(target.logs or []) + [f"Approved by {actor}."],
            now=now,
        )
        if not approved:
            raise ApplicationError(
                409,
                "The gate is no longer waiting for approval (approved, canceled or resumed concurrently).",
                category="conflict",
            )
        # Approvals are deliberately NOT written to the workflow cache: a later run must
        # stop at the gate again instead of inheriting this decision.
        runner = WorkflowRunner(self.repository, self.dispatcher)
        outcome = await runner.advance_with_lease(run_id)
        if outcome == "busy":
            run = await self.repository.refresh_workflow_run(run_id)
            await self.dispatcher.schedule_advance(run_id, run.poll_count if run else 0, 0.0)
        detail = await self._run_detail(run_id)
        detail["node_executions"] = [
            {
                "node_id": item["node_id"],
                "state": item["state"],
                "cache_hit": item["cache_hit"],
                "output_refs": item["output_refs"],
            }
            for item in detail["node_executions"]
        ]
        return detail

    async def cancel_run(
        self, project_id: str, workflow_id: str, run_id: str, *, cancel_tasks: bool
    ) -> dict[str, Any]:
        """Stop a running/waiting run (conditional UPDATE); optionally cancel its tasks."""
        run = await self._require_run(project_id, workflow_id, run_id)
        if run.status in ("succeeded", "failed"):
            raise ApplicationError(
                409,
                f"Workflow run already finished (status: {run.status}); it can no longer be canceled.",
                category=RUN_ALREADY_FINISHED,
                retryable=False,
            )
        if run.status != "canceled":
            changed = await self.repository.cancel_workflow_run(
                run_id, cancel_tasks=cancel_tasks, message=RUN_CANCELED_MESSAGE, now=_now()
            )
            if not changed:
                run = await self._require_run(project_id, workflow_id, run_id)
                if run.status != "canceled":
                    raise ApplicationError(
                        409,
                        f"Workflow run already finished (status: {run.status}); it can no longer be canceled.",
                        category=RUN_ALREADY_FINISHED,
                        retryable=False,
                    )
        result = {"canceled": [], "already_finished": []}
        if cancel_tasks:
            task_ids: list[str] = []
            export_ids: list[str] = []
            for ne in await self.repository.refresh_node_executions(run_id):
                output = ne.output_refs or {}
                if ne.node_type == "VideoGenerate":
                    task_ids.extend(str(tid) for tid in output.get("task_ids") or [])
                if ne.node_type == "VideoExport" and output.get("export_id"):
                    export_ids.append(str(output["export_id"]))
            result = await cancel_started_work(self.repository, project_id, task_ids, export_ids)
        detail = await self._run_detail(run_id)
        detail["canceled_work_ids"] = result["canceled"]
        detail["already_finished_work_ids"] = result["already_finished"]
        return detail

    @staticmethod
    def node_types() -> list[dict[str, Any]]:
        return node_type_catalog()
