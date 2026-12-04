from __future__ import annotations
import json
from datetime import datetime
from typing import Any, Literal
from typing_extensions import TypeAliasType
from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, ConfigDict, Field, model_validator

from muse_orchestrator.core.security import verify_single_admin
from muse_orchestrator.api.arq_dispatch import get_workflow_dispatcher
from muse_orchestrator.api.dependencies import get_studio_repository
from muse_orchestrator.application.workflow_service import WorkflowService
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import NodeExecutionState
from muse_orchestrator.services.workflow_dispatch import WorkflowDispatcher
from muse_orchestrator.services.workflow_engine import (
    MAX_WORKFLOW_EDGES,
    MAX_WORKFLOW_NODES,
)

router = APIRouter(
    prefix="/api/v1/projects/{project_id}/workflows", tags=["M3 Workflow Canvas"]
)
# Project-independent catalog of node types (ports, executor kind, quota, config schema).
catalog_router = APIRouter(prefix="/api/v1/workflow-node-types", tags=["M3 Workflow Canvas"])

MAX_GRAPH_JSON_CHARS = 1_000_000
MAX_UI_LAYOUT_JSON_CHARS = 256_000


def get_workflow_service(
    repository: StudioRepository = Depends(get_studio_repository),
    dispatcher: WorkflowDispatcher = Depends(get_workflow_dispatcher),
) -> WorkflowService:
    return WorkflowService(repository, dispatcher)


def _json_size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False, default=str))


def _check_graph_size(nodes: Any, edges: Any, ui_layout: Any) -> None:
    if _json_size(nodes) + _json_size(edges) > MAX_GRAPH_JSON_CHARS:
        raise ValueError(
            f"nodes/edges exceed {MAX_GRAPH_JSON_CHARS} characters of JSON"
        )
    if _json_size(ui_layout) > MAX_UI_LAYOUT_JSON_CHARS:
        raise ValueError(
            f"ui_layout exceeds {MAX_UI_LAYOUT_JSON_CHARS} characters of JSON"
        )


class WorkflowCreateIn(BaseModel):
    name: str = Field(default="Từ kịch bản đến phim", min_length=1, max_length=255)
    description: str = Field(
        default="Đọc kịch bản, dựng Story Bible và shot, sinh video rồi ghép và xuất phim; dừng ở các bước cần duyệt.",
        max_length=4000,
    )
    use_default_m3_template: bool = Field(default=True)
    # Built-in graph used when use_default_m3_template is true and no nodes are given:
    # m3_default (script -> prompts -> gate) or production_v1 (adds VideoGenerate ->
    # WaitForTask -> TimelineAssemble -> VideoExport after the gate).
    # Omitted/null means m3_default (kept optional so existing clients stay valid).
    template: Literal["m3_default", "production_v1"] | None = Field(default=None)
    nodes: list[dict[str, Any]] = Field(
        default_factory=list, max_length=MAX_WORKFLOW_NODES
    )
    edges: list[dict[str, Any]] = Field(
        default_factory=list, max_length=MAX_WORKFLOW_EDGES
    )
    ui_layout: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _bound_size(self) -> "WorkflowCreateIn":
        _check_graph_size(self.nodes, self.edges, self.ui_layout)
        return self


class WorkflowGraphUpdateIn(BaseModel):
    nodes: list[dict[str, Any]] = Field(..., max_length=MAX_WORKFLOW_NODES)
    edges: list[dict[str, Any]] = Field(..., max_length=MAX_WORKFLOW_EDGES)
    ui_layout: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _bound_size(self) -> "WorkflowGraphUpdateIn":
        _check_graph_size(self.nodes, self.edges, self.ui_layout)
        return self


class WorkflowLayoutOnlyIn(BaseModel):
    """Chỉ lưu vị trí kéo thả node trên Canvas, không tạo version logic mới và không xoá cache."""

    ui_layout: dict[str, Any]

    @model_validator(mode="after")
    def _bound_size(self) -> "WorkflowLayoutOnlyIn":
        _check_graph_size([], [], self.ui_layout)
        return self


JsonValue = TypeAliasType(
    "JsonValue",
    str | int | float | bool | None | list["JsonValue"] | dict[str, "JsonValue"],
)


class WorkflowNodeOut(BaseModel):
    model_config = ConfigDict(extra="allow")

    node_id: str
    node_type: str
    config: dict[str, JsonValue] = Field(default_factory=dict)
    inputs: dict[str, JsonValue] = Field(default_factory=dict)
    outputs: dict[str, JsonValue] = Field(default_factory=dict)


class WorkflowEdgeOut(BaseModel):
    model_config = ConfigDict(extra="allow")

    edge_id: str
    source_node_id: str
    source_port: str
    target_node_id: str
    target_port: str


class WorkflowCreateOut(BaseModel):
    id: str
    project_id: str
    name: str
    current_version: int
    execution_order: list[str]
    cache_keys: dict[str, str]
    nodes: list[WorkflowNodeOut]
    edges: list[WorkflowEdgeOut]
    ui_layout: dict[str, JsonValue]


class WorkflowGraphUpdateOut(BaseModel):
    id: str
    current_version: int
    execution_order: list[str]
    cache_keys: dict[str, str]


class WorkflowLayoutSaveOut(BaseModel):
    workflow_id: str
    version_number: int
    ui_layout_saved: bool


class WorkflowDryRunOut(BaseModel):
    run_id: str
    run_mode: Literal["dry_run"]
    status: Literal["succeeded"]
    execution_mode: Literal["planning_only"]
    execution_plan_order: list[str]
    cache_keys: dict[str, str]


RunStatus = Literal["running", "succeeded", "waiting_approval", "failed", "canceled"]
ExecutionMode = Literal["simulation", "real", "mixed"]


class WorkflowNodeExecutionOut(BaseModel):
    node_id: str
    node_type: str
    state: NodeExecutionState
    cache_key: str
    cache_hit: bool
    logs: list[str]
    output_refs: dict[str, JsonValue]
    error_category: str | None = None
    started_at: datetime | None = None
    ended_at: datetime | None = None


class WorkflowSpendingNodeOut(BaseModel):
    node_id: str
    node_type: str
    connection_id: str
    connection_name: str
    provider_type: str
    live: bool = Field(description="False for the mock provider (no quota is spent).")
    model_id: str
    only_changed: bool
    scene_id: str | None = None
    shot_count: int = Field(description="Shots targeted (upper bound; unchanged shots are skipped when only_changed).")
    shot_cap: int


class WorkflowExecutionOut(BaseModel):
    run_id: str
    status: RunStatus
    execution_mode: ExecutionMode
    execution_plan_order: list[str]
    node_executions: list[WorkflowNodeExecutionOut]
    workflow_id: str | None = None
    workflow_version: int | None = None
    run_mode: Literal["full", "from_here", "downstream"] | None = None
    error_message: str | None = None
    created_at: datetime | None = None
    finished_at: datetime | None = None
    spending_nodes: list[WorkflowSpendingNodeOut] = Field(default_factory=list)


class WorkflowRunDetailOut(BaseModel):
    run_id: str
    workflow_id: str
    workflow_version: int
    run_mode: Literal["full", "dry_run", "from_here", "downstream"]
    status: RunStatus
    execution_mode: Literal["simulation", "real", "mixed", "planning_only"]
    execution_plan_order: list[str]
    error_message: str | None = None
    created_at: datetime
    finished_at: datetime | None = None
    spending_nodes: list[WorkflowSpendingNodeOut] = Field(default_factory=list)
    node_executions: list[WorkflowNodeExecutionOut]


class WorkflowRunCancelOut(WorkflowRunDetailOut):
    canceled_work_ids: list[str] = Field(
        default_factory=list, description="Generation tasks / exports canceled by cancel_tasks=true."
    )
    already_finished_work_ids: list[str] = Field(default_factory=list)


class WorkflowRunSummaryOut(BaseModel):
    run_id: str
    workflow_version: int
    run_mode: Literal["full", "dry_run", "from_here", "downstream"]
    status: RunStatus
    execution_mode: Literal["simulation", "real", "mixed", "planning_only"]
    error_message: str | None = None
    created_at: datetime
    finished_at: datetime | None = None
    node_state_counts: dict[str, int]


class WorkflowApprovalNodeOut(BaseModel):
    node_id: str
    state: NodeExecutionState
    cache_hit: bool
    output_refs: dict[str, JsonValue]


class WorkflowApprovalOut(BaseModel):
    run_id: str
    status: RunStatus
    execution_mode: ExecutionMode
    node_executions: list[WorkflowApprovalNodeOut]
    error_message: str | None = None


class WorkflowPreflightOut(BaseModel):
    workflow_id: str
    workflow_version: int
    run_mode: Literal["full", "dry_run", "from_here", "downstream"]
    start_node_id: str | None = None
    execution_plan_order: list[str]
    execution_mode: ExecutionMode
    spends_quota: bool = Field(description="True when a spending node uses a live (non-mock) provider.")
    spending_nodes: list[WorkflowSpendingNodeOut]
    quota_confirmation: str = Field(
        description="Echo this value as quota_confirmation in the run request after the operator confirmed."
    )


class WorkflowNodeTypeOut(BaseModel):
    node_type: str
    inputs: dict[str, str]
    outputs: dict[str, str]
    executor: Literal["real", "gate", "simulated"]
    spends_quota: bool
    cacheable: bool
    config_schema: dict[str, JsonValue]


WorkflowRunOut = WorkflowDryRunOut | WorkflowExecutionOut


class WorkflowPreflightIn(BaseModel):
    run_mode: Literal["full", "dry_run", "from_here", "downstream"] = "full"
    start_node_id: str | None = Field(default=None, max_length=64)
    force_rerun: bool = False

    @model_validator(mode="after")
    def require_start_node_for_partial_runs(self) -> "WorkflowPreflightIn":
        if self.run_mode in ("from_here", "downstream") and not self.start_node_id:
            raise ValueError(
                "start_node_id is required for from_here and downstream run modes."
            )
        return self


class WorkflowRunRequestIn(WorkflowPreflightIn):
    # Required (409 quota_confirmation_required) for full/from_here/downstream; must equal
    # the preflight value for the current graph/plan (409 quota_confirmation_stale).
    quota_confirmation: str | None = Field(default=None, max_length=128)


@router.get("", response_model=WorkflowCreateOut)
async def get_latest_project_workflow(
    project_id: str,
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowCreateOut:
    return await service.get_latest_workflow(project_id)


@router.get("/{workflow_id}", response_model=WorkflowCreateOut)
async def get_project_workflow(
    project_id: str,
    workflow_id: str,
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowCreateOut:
    return await service.get_workflow(project_id, workflow_id)


@router.post("", response_model=WorkflowCreateOut, status_code=status.HTTP_201_CREATED)
async def create_workflow(
    project_id: str,
    payload: WorkflowCreateIn,
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowCreateOut:
    return await service.create_workflow(project_id, payload.model_dump())


@router.put("/{workflow_id}/graph", response_model=WorkflowGraphUpdateOut)
async def update_workflow_graph(
    project_id: str,
    workflow_id: str,
    payload: WorkflowGraphUpdateIn,
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowGraphUpdateOut:
    return await service.update_graph(project_id, workflow_id, payload.model_dump())


@router.patch("/{workflow_id}/layout", response_model=WorkflowLayoutSaveOut)
async def autosave_canvas_layout(
    project_id: str,
    workflow_id: str,
    payload: WorkflowLayoutOnlyIn,
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowLayoutSaveOut:
    """Lưu vị trí toạ độ node trên Canvas mà không làm thay đổi Merkle Cache Key của logic."""
    return await service.save_layout(project_id, workflow_id, payload.ui_layout)


@router.post(
    "/{workflow_id}/runs",
    response_model=WorkflowRunOut,
    status_code=status.HTTP_201_CREATED,
)
async def execute_workflow(
    project_id: str,
    workflow_id: str,
    payload: WorkflowRunRequestIn,
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowRunOut:
    return await service.execute(project_id, workflow_id, payload.model_dump())


@router.post("/{workflow_id}/runs/preflight", response_model=WorkflowPreflightOut)
async def preflight_workflow_run(
    project_id: str,
    workflow_id: str,
    payload: WorkflowPreflightIn,
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowPreflightOut:
    """What a run would spend (provider, mock/live, connection, model, shot count) plus the
    quota_confirmation token a non-dry run must echo. Never executes or spends anything."""
    return await service.preflight(project_id, workflow_id, payload.model_dump())


@router.get("/{workflow_id}/runs", response_model=list[WorkflowRunSummaryOut])
async def list_workflow_runs(
    project_id: str,
    workflow_id: str,
    limit: int = Query(default=20, ge=1, le=100),
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> list[WorkflowRunSummaryOut]:
    """Run history of one workflow, newest first."""
    return await service.list_runs(project_id, workflow_id, limit)


@router.get("/{workflow_id}/runs/{run_id}", response_model=WorkflowRunDetailOut)
async def get_workflow_run(
    project_id: str,
    workflow_id: str,
    run_id: str,
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowRunDetailOut:
    return await service.get_run(project_id, workflow_id, run_id)


@router.post("/{workflow_id}/runs/{run_id}/cancel", response_model=WorkflowRunCancelOut)
async def cancel_workflow_run(
    project_id: str,
    workflow_id: str,
    run_id: str,
    cancel_tasks: bool = Query(default=False),
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowRunCancelOut:
    """Stop a running or waiting run (409 workflow_run_already_finished once it ended;
    idempotent for a canceled run). cancel_tasks=true also cancels the generation tasks and
    export the run started, through the existing queue/export cancel use cases."""
    return await service.cancel_run(project_id, workflow_id, run_id, cancel_tasks=cancel_tasks)


@router.post(
    "/{workflow_id}/runs/{run_id}/nodes/{node_id}/approve",
    response_model=WorkflowApprovalOut,
)
async def approve_manual_gate_and_resume(
    project_id: str,
    workflow_id: str,
    run_id: str,
    node_id: str,
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> WorkflowApprovalOut:
    """Duyệt cổng ManualApproval và chạy tiếp tới cổng ManualApproval kế tiếp (nếu có)."""
    return await service.approve_gate(project_id, workflow_id, run_id, node_id, actor)


@catalog_router.get("", response_model=list[WorkflowNodeTypeOut])
async def list_workflow_node_types(
    service: WorkflowService = Depends(get_workflow_service),
    actor: str = Depends(verify_single_admin),
) -> list[WorkflowNodeTypeOut]:
    """Every node type: typed ports, executor (real | gate | simulated), quota use, config schema."""
    return service.node_types()
