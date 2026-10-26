"""Real workflow execution: executors, quota confirmation, async advancement, cancel, history."""

from __future__ import annotations

import os
import shutil
import tempfile
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_wf_exec_test_"))

from muse_orchestrator.core.config import settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import (  # noqa: E402
    Asset,
    Base,
    GenerationTaskRecord,
    NodeExecution,
    QueueTaskState,
    ShotTakeRecord,
    WorkflowCacheEntry,
    WorkflowRun,
)
from muse_orchestrator.services import workflow_executors  # noqa: E402
from muse_orchestrator.services.asset_storage import LocalAssetStorage  # noqa: E402
from muse_orchestrator.services.generation_queue import GenerationQueueService  # noqa: E402
from muse_orchestrator.workers import queue_worker  # noqa: E402

from tests.workflow_support import (  # noqa: E402
    applied_project,
    confirmed_run,
    mock_connection,
    preflight,
    runs_url,
)

ADMIN_TOKEN = "workflow-executor-admin-token-0123456789"
_HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


@dataclass
class RecordingPool:
    """ARQ pool double: records jobs and dedupes job ids like ARQ does for queued jobs."""

    jobs: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = field(default_factory=list)
    seen_ids: set[str] = field(default_factory=set)

    async def enqueue_job(self, function: str, *args: Any, **kwargs: Any) -> object | None:
        job_id = kwargs.get("_job_id")
        if job_id is not None and job_id in self.seen_ids:
            return None
        if job_id is not None:
            self.seen_ids.add(job_id)
        self.jobs.append((function, args, kwargs))
        return object()

    def named(self, function: str) -> list[tuple[tuple[Any, ...], dict[str, Any]]]:
        return [(args, kwargs) for name, args, kwargs in self.jobs if name == function]


@dataclass
class Env:
    client: AsyncClient
    factory: async_sessionmaker[AsyncSession]
    pool: RecordingPool


@pytest.fixture()
async def env() -> AsyncIterator[Env]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    previous_factory = queue_worker.AsyncSessionLocal
    queue_worker.AsyncSessionLocal = factory
    previous_pool = getattr(app.state, "arq_pool", None)
    pool = RecordingPool()
    app.state.arq_pool = pool
    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        yield Env(ac, factory, pool)
    app.dependency_overrides.clear()
    queue_worker.AsyncSessionLocal = previous_factory
    if previous_pool is None:
        if hasattr(app.state, "arq_pool"):
            delattr(app.state, "arq_pool")
    else:
        app.state.arq_pool = previous_pool
    await engine.dispose()


def _graph(nodes: list[dict[str, Any]], edges: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {"use_default_m3_template": False, "nodes": nodes, "edges": edges or []}


def _edge(eid: str, src: str, sport: str, dst: str, dport: str) -> dict[str, str]:
    return {"edge_id": eid, "source_node_id": src, "source_port": sport, "target_node_id": dst, "target_port": dport}


async def _workflow(client: AsyncClient, project_id: str, body: dict[str, Any]) -> str:
    created = await client.post(f"/api/v1/projects/{project_id}/workflows", json=body)
    assert created.status_code == 201, created.text
    return created.json()["id"]


async def _generate_and_wait(client: AsyncClient, project_id: str, conn_id: str, **video_config: Any) -> str:
    """Workflow VideoGenerate -> WaitForTask (no upstream, so nothing simulated feeds it)."""
    return await _workflow(
        client,
        project_id,
        _graph(
            [
                {"node_id": "vid", "node_type": "VideoGenerate", "config": {"connection_id": conn_id, **video_config}},
                {"node_id": "wait", "node_type": "WaitForTask", "config": {}},
            ],
            [_edge("e1", "vid", "task", "wait", "task")],
        ),
    )


async def _count(env: Env, model: Any) -> int:
    async with env.factory() as db:
        return int((await db.execute(select(func.count()).select_from(model))).scalar_one())


async def _tasks(env: Env, project_id: str) -> list[GenerationTaskRecord]:
    async with env.factory() as db:
        return list(
            (await db.execute(select(GenerationTaskRecord).where(GenerationTaskRecord.project_id == project_id)))
            .scalars()
            .all()
        )


async def _drive_tasks_to_terminal(env: Env, task_ids: list[str]) -> None:
    for task_id in task_ids:
        for _ in range(12):
            async with env.factory() as db:
                task = await GenerationQueueService.step_task(db, task_id)
                if task.state in (QueueTaskState.SUCCEEDED, QueueTaskState.FAILED, QueueTaskState.CANCELED):
                    break
        async with env.factory() as db:
            task = await db.get(GenerationTaskRecord, task_id)
            assert task is not None and task.state == QueueTaskState.SUCCEEDED, (task.state, task.error_category)


def _nodes(run: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {node["node_id"]: node for node in run["node_executions"]}


# --- quota confirmation ------------------------------------------------------------------


async def test_full_run_without_confirmation_is_409_and_creates_nothing(env: Env) -> None:
    project_id = await applied_project(env.client)
    workflow_id = await _workflow(env.client, project_id, {})
    url = runs_url(project_id, workflow_id)
    for body in ({"run_mode": "full"}, {"run_mode": "full", "quota_confirmation": ""}):
        response = await env.client.post(url, json=body)
        assert response.status_code == 409, response.text
        assert response.json()["category"] == "quota_confirmation_required"
        assert response.json()["retryable"] is False
    assert await _count(env, WorkflowRun) == 0
    # dry_run never spends and needs no confirmation.
    dry = await env.client.post(url, json={"run_mode": "dry_run"})
    assert dry.status_code == 201, dry.text
    assert dry.json()["execution_mode"] == "planning_only"
    assert await _count(env, NodeExecution) == 0


async def test_preflight_lists_spending_nodes_and_a_stale_confirmation_is_409(env: Env) -> None:
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _generate_and_wait(env.client, project_id, conn_id)
    url = runs_url(project_id, workflow_id)

    pre = await preflight(env.client, url)
    assert pre.status_code == 200, pre.text
    body = pre.json()
    assert body["spends_quota"] is False  # mock provider: labelled as not spending
    assert body["spending_nodes"] == [
        {
            "node_id": "vid",
            "node_type": "VideoGenerate",
            "connection_id": conn_id,
            "connection_name": "mock-wf",
            "provider_type": "mock",
            "live": False,
            "model_id": "muse-video-mock-v1",
            "only_changed": True,
            "scene_id": None,
            "shot_count": 2,
            "shot_cap": 50,
        }
    ]
    token = body["quota_confirmation"]
    assert len(token) == 64

    # The graph changes after the preflight: the token no longer matches.
    current = (await env.client.get(f"/api/v1/projects/{project_id}/workflows/{workflow_id}")).json()
    for node in current["nodes"]:
        if node["node_id"] == "vid":
            node["config"]["model_id"] = "muse-video-mock-v2"
    saved = await env.client.put(
        f"/api/v1/projects/{project_id}/workflows/{workflow_id}/graph",
        json={"nodes": current["nodes"], "edges": current["edges"], "ui_layout": {}},
    )
    assert saved.status_code == 200, saved.text
    stale = await env.client.post(url, json={"run_mode": "full", "quota_confirmation": token})
    assert stale.status_code == 409, stale.text
    assert stale.json()["category"] == "quota_confirmation_stale"
    assert await _count(env, GenerationTaskRecord) == 0
    assert await _count(env, WorkflowRun) == 0


async def test_missing_model_on_a_real_provider_is_422_before_anything_runs(env: Env) -> None:
    project_id = await applied_project(env.client)
    created = await env.client.post(
        "/api/v1/connections",
        json={"name": "real-gw", "provider_type": "muse2api", "base_url": "http://localhost:9"},
    )
    assert created.status_code == 201, created.text
    workflow_id = await _generate_and_wait(env.client, project_id, created.json()["id"])
    url = runs_url(project_id, workflow_id)
    pre = await preflight(env.client, url)
    assert pre.status_code == 422, pre.text
    assert "model_id is required" in pre.json()["detail"]
    run = await env.client.post(url, json={"run_mode": "full", "quota_confirmation": "x" * 64})
    assert run.status_code == 422, run.text
    assert await _count(env, WorkflowRun) == 0


async def test_invalid_spending_config_is_422_invalid_node_config(env: Env) -> None:
    project_id = await applied_project(env.client)
    workflow_id = await _workflow(
        env.client, project_id, _graph([{"node_id": "vid", "node_type": "VideoGenerate", "config": {}}])
    )
    pre = await preflight(env.client, runs_url(project_id, workflow_id))
    assert pre.status_code == 422, pre.text
    assert pre.json()["category"] == "invalid_node_config"
    assert "connection_id" in pre.json()["detail"]


async def test_mock_provider_disabled_fails_closed_at_preflight_run_and_execution(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = {"X-Studio-Admin-Token": ADMIN_TOKEN}
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    gate_graph = _graph(
        [
            {"node_id": "gate", "node_type": "ManualApproval", "config": {}},
            {"node_id": "vid", "node_type": "VideoGenerate", "config": {"connection_id": conn_id}},
        ],
        [_edge("e1", "gate", "out", "vid", "prompt")],
    )
    workflow_id = await _workflow(env.client, project_id, gate_graph)
    url = runs_url(project_id, workflow_id)
    token = (await preflight(env.client, url)).json()["quota_confirmation"]
    started = await env.client.post(url, json={"run_mode": "full", "quota_confirmation": token})
    assert started.status_code == 201, started.text
    assert started.json()["status"] == "waiting_approval"

    monkeypatch.setattr(settings, "environment", "production")
    monkeypatch.setattr(settings, "studio_admin_token", ADMIN_TOKEN)
    monkeypatch.setattr(settings, "allow_mock_provider", False)

    pre = await env.client.post(f"{url}/preflight", json={"run_mode": "full"}, headers=headers)
    assert pre.status_code == 422, pre.text
    assert pre.json()["category"] == "mock_provider_disabled"
    rerun = await env.client.post(url, json={"run_mode": "full", "quota_confirmation": token}, headers=headers)
    assert rerun.status_code == 422, rerun.text
    assert rerun.json()["category"] == "mock_provider_disabled"

    # A run approved after the gate closed fails the node instead of enqueueing.
    approved = await env.client.post(
        f"{url}/{started.json()['run_id']}/nodes/gate/approve", headers=headers
    )
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "failed"
    detail = (await env.client.get(f"{url}/{started.json()['run_id']}", headers=headers)).json()
    assert _nodes(detail)["vid"]["state"] == "failed"
    assert _nodes(detail)["vid"]["error_category"] == "mock_provider_disabled"
    assert await _count(env, GenerationTaskRecord) == 0


async def test_legacy_unconfirmed_run_cannot_spend_on_approve(env: Env) -> None:
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _workflow(
        env.client,
        project_id,
        _graph(
            [
                {"node_id": "gate", "node_type": "ManualApproval", "config": {}},
                {"node_id": "vid", "node_type": "VideoGenerate", "config": {"connection_id": conn_id}},
            ],
            [_edge("e1", "gate", "out", "vid", "prompt")],
        ),
    )
    url = runs_url(project_id, workflow_id)
    run = (await confirmed_run(env.client, url)).json()
    async with env.factory() as db:  # what a run stored before quota confirmation looks like
        await db.execute(update(WorkflowRun).where(WorkflowRun.id == run["run_id"]).values(confirmation_json=None))
        await db.commit()
    refused = await env.client.post(f"{url}/{run['run_id']}/nodes/gate/approve")
    assert refused.status_code == 409, refused.text
    assert refused.json()["category"] == "quota_confirmation_required"
    assert await _count(env, GenerationTaskRecord) == 0
    assert (await env.client.get(f"{url}/{run['run_id']}")).json()["status"] == "waiting_approval"


# --- truthfulness: simulated output never feeds real work ----------------------------------


async def test_simulated_upstream_blocks_a_real_downstream_node(env: Env) -> None:
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _workflow(
        env.client,
        project_id,
        _graph(
            [
                {"node_id": "refine", "node_type": "PromptRefine", "config": {}},
                {"node_id": "gate", "node_type": "ManualApproval", "config": {}},
                {"node_id": "vid", "node_type": "VideoGenerate", "config": {"connection_id": conn_id}},
            ],
            [_edge("e1", "refine", "prompts", "gate", "in"), _edge("e2", "gate", "out", "vid", "prompt")],
        ),
    )
    url = runs_url(project_id, workflow_id)
    run = (await confirmed_run(env.client, url)).json()
    assert run["execution_mode"] == "mixed"
    assert _nodes(run)["refine"]["output_refs"]["status"] == "simulated"
    approved = await env.client.post(f"{url}/{run['run_id']}/nodes/gate/approve")
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "failed"
    detail = (await env.client.get(f"{url}/{run['run_id']}")).json()
    assert _nodes(detail)["vid"]["error_category"] == "upstream_simulated"
    assert "refine" in detail["error_message"]
    assert await _count(env, GenerationTaskRecord) == 0


async def test_simulated_cache_entry_never_satisfies_a_real_node(env: Env) -> None:
    project_id = await applied_project(env.client)
    workflow_id = await _workflow(
        env.client, project_id, _graph([{"node_id": "script", "node_type": "ScriptInput", "config": {}}])
    )
    wf = (await env.client.get(f"/api/v1/projects/{project_id}/workflows/{workflow_id}")).json()
    cache_key = wf["cache_keys"]["script"]
    async with env.factory() as db:
        db.add(
            WorkflowCacheEntry(
                cache_key=cache_key,
                project_id=project_id,
                node_type="ScriptInput",
                output_refs={"status": "simulated", "execution_kind": "simulation", "placeholder": True},
            )
        )
        await db.commit()
    url = runs_url(project_id, workflow_id)
    first = (await confirmed_run(env.client, url)).json()
    script = _nodes(first)["script"]
    assert first["status"] == "succeeded"
    assert first["execution_mode"] == "real"
    assert script["cache_hit"] is False
    assert script["output_refs"]["execution_kind"] == "deterministic"
    assert script["output_refs"]["status"] == "verified"
    # The simulated row was replaced by the verified output, which a later run may reuse.
    second = (await confirmed_run(env.client, url)).json()
    assert _nodes(second)["script"]["cache_hit"] is True
    assert _nodes(second)["script"]["output_refs"]["execution_kind"] == "deterministic"


async def test_breakdown_nodes_verify_applied_state_and_never_apply_a_draft(env: Env) -> None:
    project_id = await applied_project(env.client)
    workflow_id = await _workflow(env.client, project_id, {})
    url = runs_url(project_id, workflow_id)
    run = (await confirmed_run(env.client, url)).json()
    assert run["status"] == "waiting_approval"
    nodes = _nodes(run)
    assert nodes["n_shots"]["output_refs"]["shot_count"] == 2
    assert nodes["n_scenes"]["output_refs"]["scene_count"] == 1
    assert nodes["n_analyze"]["output_refs"]["proposal"]["shots"] == 2
    assert nodes["n_prompt"]["output_refs"]["blocker_count"] == 0
    assert len(nodes["n_prompt"]["output_refs"]["prompt_hashes"]) == 2

    # A newer draft revision is imported but not applied: the workflow refuses to proceed
    # instead of applying it (applying overwrites data and stays in the Script stage).
    draft = await env.client.post(
        f"/api/v1/projects/{project_id}/scripts/import",
        json={"raw_content": "SCENE 1: Other\nSHOT 1: Only\n- Action: A different shot\n"},
    )
    assert draft.status_code in (200, 201), draft.text
    rerun = (await confirmed_run(env.client, url)).json()
    assert rerun["status"] == "failed"
    assert _nodes(rerun)["n_bible"]["error_category"] == "script_revision_not_applied"
    shots = await env.client.get(f"/api/v1/projects/{project_id}/shots")
    assert len(shots.json()) == 2  # nothing was applied


async def test_missing_script_fails_the_script_input_node(env: Env) -> None:
    project = (await env.client.post("/api/v1/projects", json={"name": "empty"})).json()
    workflow_id = await _workflow(env.client, project["id"], {})
    run = (await confirmed_run(env.client, runs_url(project["id"], workflow_id))).json()
    assert run["status"] == "failed"
    assert _nodes(run)["n_script_in"]["error_category"] == "missing_script"
    assert _nodes(run)["n_analyze"]["state"] == "blocked"


# --- VideoGenerate / WaitForTask / advancement ----------------------------------------------


async def test_video_generate_cap_refuses_the_whole_launch(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    assert workflow_executors.WORKFLOW_MAX_SHOTS_PER_RUN == 50
    monkeypatch.setattr(workflow_executors, "WORKFLOW_MAX_SHOTS_PER_RUN", 1)
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _generate_and_wait(env.client, project_id, conn_id)
    run = (await confirmed_run(env.client, runs_url(project_id, workflow_id))).json()
    assert run["status"] == "failed"
    vid = _nodes(run)["vid"]
    assert vid["error_category"] == "workflow_shot_cap_exceeded"
    assert "above the cap of 1" in vid["logs"][-1]
    assert await _count(env, GenerationTaskRecord) == 0


async def test_generate_wait_advance_job_and_recovery_cron(env: Env) -> None:
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _generate_and_wait(env.client, project_id, conn_id)
    url = runs_url(project_id, workflow_id)
    run = (await confirmed_run(env.client, url)).json()
    assert run["status"] == "running"
    vid, wait = _nodes(run)["vid"], _nodes(run)["wait"]
    assert vid["state"] == "succeeded"
    assert vid["output_refs"]["execution_kind"] == "provider_task"
    task_ids = vid["output_refs"]["task_ids"]
    assert len(task_ids) == 2
    assert wait["state"] == "running"
    assert len(env.pool.named("process_generation_task_step")) == 2
    advance_jobs = env.pool.named("advance_workflow_run")
    assert advance_jobs and advance_jobs[0][0] == (run["run_id"],)
    assert advance_jobs[0][1]["_job_id"] == f"workflow-advance:{run['run_id']}:1"
    assert advance_jobs[0][1]["_defer_by"] == 5.0

    # Tasks still queued: the deferred job keeps the node running and backs off.
    result = await queue_worker.advance_workflow_run({"redis": env.pool}, run["run_id"])
    assert result["status"] == "running"
    assert env.pool.named("advance_workflow_run")[-1][1]["_defer_by"] == 10.0

    await _drive_tasks_to_terminal(env, task_ids)

    # Simulate a lost deferred job: the recovery cron re-schedules the RUNNING run once.
    env.pool.seen_ids.clear()
    recovered = await queue_worker.recover_running_workflow_runs_job({"redis": env.pool})
    assert recovered == {"found": 1, "scheduled": 1}
    finished = await queue_worker.advance_workflow_run({"redis": env.pool}, run["run_id"])
    assert finished["status"] == "succeeded"
    detail = (await env.client.get(f"{url}/{run['run_id']}")).json()
    assert detail["status"] == "succeeded"
    assert detail["execution_mode"] == "real"
    out = _nodes(detail)["wait"]["output_refs"]
    assert len(out["take_ids"]) == 2 and len(out["asset_ids"]) == 2
    assert await queue_worker.recover_running_workflow_runs_job({"redis": env.pool}) == {"found": 0, "scheduled": 0}


async def test_advance_job_exits_when_another_advancer_holds_the_lease(env: Env) -> None:
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _generate_and_wait(env.client, project_id, conn_id)
    run = (await confirmed_run(env.client, runs_url(project_id, workflow_id))).json()
    async with env.factory() as db:
        from datetime import datetime, timedelta, timezone

        await db.execute(
            update(WorkflowRun)
            .where(WorkflowRun.id == run["run_id"])
            .values(lease_token="other", lease_expires_at=datetime.now(timezone.utc) + timedelta(minutes=5))
        )
        await db.commit()
    assert (await queue_worker.advance_workflow_run({"redis": env.pool}, run["run_id"]))["status"] == "busy"
    # A live lease also hides the run from the recovery cron.
    assert (await queue_worker.recover_running_workflow_runs_job({"redis": env.pool}))["found"] == 0


@pytest.mark.parametrize(
    ("final_state", "category", "expected"),
    [
        (QueueTaskState.FAILED, "rate_limited", "rate_limited"),
        (QueueTaskState.POLL_TIMEOUT, None, "task_poll_timeout"),
        (QueueTaskState.CANCELED, None, "task_canceled"),
    ],
)
async def test_wait_for_task_follows_the_task_failure_category(
    env: Env, final_state: QueueTaskState, category: str | None, expected: str
) -> None:
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _generate_and_wait(env.client, project_id, conn_id)
    url = runs_url(project_id, workflow_id)
    run = (await confirmed_run(env.client, url)).json()
    task_ids = _nodes(run)["vid"]["output_refs"]["task_ids"]
    async with env.factory() as db:
        await db.execute(
            update(GenerationTaskRecord)
            .where(GenerationTaskRecord.id == task_ids[0])
            .values(state=final_state, error_category=category, error_message_redacted="upstream said no")
        )
        await db.execute(
            update(GenerationTaskRecord)
            .where(GenerationTaskRecord.id == task_ids[1])
            .values(state=QueueTaskState.SUCCEEDED)
        )
        await db.commit()
    assert (await queue_worker.advance_workflow_run({"redis": env.pool}, run["run_id"]))["status"] == "failed"
    detail = (await env.client.get(f"{url}/{run['run_id']}")).json()
    wait = _nodes(detail)["wait"]
    assert wait["state"] == "failed"
    assert wait["error_category"] == expected
    assert wait["output_refs"]["failed_task_ids"] == [task_ids[0]]


async def test_wait_for_task_follows_a_retry_of_a_failed_task(env: Env) -> None:
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _generate_and_wait(env.client, project_id, conn_id)
    url = runs_url(project_id, workflow_id)
    run = (await confirmed_run(env.client, url)).json()
    task_ids = _nodes(run)["vid"]["output_refs"]["task_ids"]
    async with env.factory() as db:
        await db.execute(
            update(GenerationTaskRecord)
            .where(GenerationTaskRecord.id == task_ids[0])
            .values(state=QueueTaskState.FAILED, error_message_redacted="all accounts are busy")
        )
        await db.execute(
            update(GenerationTaskRecord)
            .where(GenerationTaskRecord.id == task_ids[1])
            .values(state=QueueTaskState.SUCCEEDED)
        )
        await db.commit()
        failed_shot = (await db.get(GenerationTaskRecord, task_ids[0])).shot_id
    retry = await env.client.post("/api/v1/queue/tasks", json={
        "shot_id": failed_shot, "connection_id": conn_id, "force_retry": True})
    assert retry.status_code == 201, retry.text
    retry_id = retry.json()["id"]
    assert retry_id != task_ids[0]

    # The retry is still queued: the run waits for it instead of failing.
    assert (await queue_worker.advance_workflow_run({"redis": env.pool}, run["run_id"]))["status"] == "running"
    detail = (await env.client.get(f"{url}/{run['run_id']}")).json()
    assert _nodes(detail)["wait"]["output_refs"]["pending_task_ids"] == [retry_id]

    async with env.factory() as db:
        await db.execute(
            update(GenerationTaskRecord)
            .where(GenerationTaskRecord.id == retry_id)
            .values(state=QueueTaskState.SUCCEEDED)
        )
        await db.commit()
    assert (await queue_worker.advance_workflow_run({"redis": env.pool}, run["run_id"]))["status"] == "succeeded"
    detail = (await env.client.get(f"{url}/{run['run_id']}")).json()
    assert sorted(_nodes(detail)["wait"]["output_refs"]["task_ids"]) == sorted([retry_id, task_ids[1]])


async def test_cancel_with_cancel_tasks_stops_the_run_and_its_tasks(env: Env) -> None:
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _generate_and_wait(env.client, project_id, conn_id)
    url = runs_url(project_id, workflow_id)
    run = (await confirmed_run(env.client, url)).json()
    task_ids = _nodes(run)["vid"]["output_refs"]["task_ids"]

    canceled = await env.client.post(f"{url}/{run['run_id']}/cancel", params={"cancel_tasks": "true"})
    assert canceled.status_code == 200, canceled.text
    body = canceled.json()
    assert body["status"] == "canceled"
    assert body["error_message"] == "Workflow run was canceled by the operator."
    assert sorted(body["canceled_work_ids"]) == sorted(task_ids)
    assert _nodes(body)["wait"]["state"] == "canceled"
    assert {t.state for t in await _tasks(env, project_id)} == {QueueTaskState.CANCELED}

    # Idempotent, and a later advance job never resumes a canceled run.
    again = await env.client.post(f"{url}/{run['run_id']}/cancel")
    assert again.status_code == 200 and again.json()["status"] == "canceled"
    assert (await queue_worker.advance_workflow_run({"redis": env.pool}, run["run_id"]))["status"] == "canceled"
    approve = await env.client.post(f"{url}/{run['run_id']}/nodes/wait/approve")
    assert approve.status_code == 409


async def test_cancel_without_cancel_tasks_keeps_tasks_and_finished_runs_are_409(env: Env) -> None:
    project_id = await applied_project(env.client)
    conn_id = await mock_connection(env.client)
    workflow_id = await _generate_and_wait(env.client, project_id, conn_id)
    url = runs_url(project_id, workflow_id)
    run = (await confirmed_run(env.client, url)).json()
    canceled = await env.client.post(f"{url}/{run['run_id']}/cancel")
    assert canceled.status_code == 200, canceled.text
    assert canceled.json()["canceled_work_ids"] == []
    assert {t.state for t in await _tasks(env, project_id)} == {QueueTaskState.QUEUED}

    finished_wf = await _workflow(
        env.client, project_id, _graph([{"node_id": "script", "node_type": "ScriptInput", "config": {}}])
    )
    finished_url = runs_url(project_id, finished_wf)
    done = (await confirmed_run(env.client, finished_url)).json()
    assert done["status"] == "succeeded"
    late = await env.client.post(f"{finished_url}/{done['run_id']}/cancel")
    assert late.status_code == 409, late.text
    assert late.json()["category"] == "workflow_run_already_finished"


async def test_second_approve_is_409_and_the_run_resumes_once(env: Env) -> None:
    # True concurrency (separate connections, row locks) is covered on PostgreSQL in
    # tests/test_postgres_integration.py; in-memory SQLite shares one connection.
    project_id = await applied_project(env.client)
    workflow_id = await _workflow(
        env.client,
        project_id,
        _graph(
            [
                {"node_id": "gate", "node_type": "ManualApproval", "config": {}},
                {"node_id": "after", "node_type": "Condition/Filter", "config": {}},
            ],
            [_edge("e1", "gate", "out", "after", "in")],
        ),
    )
    url = runs_url(project_id, workflow_id)
    run = (await confirmed_run(env.client, url)).json()
    first = await env.client.post(f"{url}/{run['run_id']}/nodes/gate/approve")
    second = await env.client.post(f"{url}/{run['run_id']}/nodes/gate/approve")
    assert (first.status_code, second.status_code) == (200, 409)
    detail = (await env.client.get(f"{url}/{run['run_id']}")).json()
    assert detail["status"] == "succeeded"
    assert _nodes(detail)["after"]["output_refs"]["status"] == "simulated"


# --- history and catalog ----------------------------------------------------------------------


async def test_run_history_list_and_detail(env: Env) -> None:
    project_id = await applied_project(env.client)
    other = (await env.client.post("/api/v1/projects", json={"name": "other"})).json()["id"]
    workflow_id = await _workflow(env.client, project_id, {})
    url = runs_url(project_id, workflow_id)
    dry = (await env.client.post(url, json={"run_mode": "dry_run"})).json()
    full = (await confirmed_run(env.client, url)).json()

    listed = await env.client.get(url)
    assert listed.status_code == 200, listed.text
    items = listed.json()
    assert [item["run_id"] for item in items] == [full["run_id"], dry["run_id"]]
    assert items[0]["status"] == "waiting_approval"
    assert items[0]["execution_mode"] == "real"
    assert items[0]["node_state_counts"] == {"succeeded": 6, "waiting_approval": 1}
    assert items[1]["execution_mode"] == "planning_only"
    assert len((await env.client.get(url, params={"limit": 1})).json()) == 1
    assert (await env.client.get(url, params={"limit": 0})).status_code == 422
    assert (await env.client.get(url, params={"limit": 101})).status_code == 422

    detail = await env.client.get(f"{url}/{full['run_id']}")
    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert body["run_mode"] == "full"
    assert body["created_at"].endswith("Z")
    assert [n["node_id"] for n in body["node_executions"]] == body["execution_plan_order"]

    assert (await env.client.get(f"{url}/run_missing")).status_code == 404
    foreign = runs_url(other, workflow_id)
    assert (await env.client.get(foreign)).status_code == 404
    assert (await env.client.get(f"{foreign}/{full['run_id']}")).status_code == 404
    assert (await env.client.post(f"{foreign}/{full['run_id']}/cancel")).status_code == 404


async def test_node_type_catalog(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    response = await env.client.get("/api/v1/workflow-node-types")
    assert response.status_code == 200, response.text
    catalog = {item["node_type"]: item for item in response.json()}
    assert len(catalog) == 22
    video = catalog["VideoGenerate"]
    assert video["executor"] == "real" and video["spends_quota"] is True and video["cacheable"] is False
    assert video["inputs"] == {"prompt": "Prompt"} and video["outputs"] == {"task": "TaskRef"}
    assert {"connection_id", "model_id", "only_changed", "scene_id"} <= set(video["config_schema"]["properties"])
    assert video["config_schema"]["required"] == ["connection_id"]
    assert catalog["ManualApproval"]["executor"] == "gate"
    assert catalog["PromptRefine"]["executor"] == "simulated"
    assert catalog["ScriptInput"]["cacheable"] is True
    real = {name for name, item in catalog.items() if item["executor"] == "real"}
    assert real == {
        "ScriptInput", "ScriptAnalyze", "StoryBibleBuild", "SceneBreakdown", "ShotBreakdown",
        "PromptTemplate", "VideoGenerate", "WaitForTask", "TimelineAssemble", "VideoExport",
    }
    assert [name for name, item in catalog.items() if item["spends_quota"]] == ["VideoGenerate"]

    monkeypatch.setattr(settings, "studio_admin_token", ADMIN_TOKEN)
    assert (await env.client.get("/api/v1/workflow-node-types")).status_code == 401


async def test_production_v1_template_is_optional_and_existing_default_unchanged(env: Env) -> None:
    project_id = await applied_project(env.client)
    default = (await env.client.post(f"/api/v1/projects/{project_id}/workflows", json={})).json()
    assert len(default["nodes"]) == 7
    production = await env.client.post(
        f"/api/v1/projects/{project_id}/workflows", json={"template": "production_v1"}
    )
    assert production.status_code == 201, production.text
    body = production.json()
    assert body["execution_order"][-4:] == ["n_video", "n_wait", "n_timeline", "n_export"]
    assert (
        await env.client.post(f"/api/v1/projects/{project_id}/workflows", json={"template": "nope"})
    ).status_code == 422


# --- production_v1 end to end ---------------------------------------------------------------


@pytest.fixture
def real_ffmpeg() -> None:
    if _HAVE_FFMPEG:
        return
    if os.environ.get("REQUIRE_FFMPEG") == "1":
        pytest.fail("REQUIRE_FFMPEG=1 but ffmpeg/ffprobe are not installed.")
    pytest.skip("ffmpeg and ffprobe are not installed")


async def _replace_take_media_with_real_video(env: Env, project_id: str, tmp_path: Path) -> None:
    """The mock provider's MP4 bytes are not decodable; give each take a real H.264 file so
    the export path (FFmpeg render + FFprobe verification) runs for real."""
    from tests.pipeline_e2e_support import build_test_video

    real = build_test_video(tmp_path / "take.mp4", seconds=5, fps=24, size="320x180")
    storage = LocalAssetStorage(settings.media_root)
    async with env.factory() as db:
        takes = (
            await db.execute(select(ShotTakeRecord).where(ShotTakeRecord.project_id == project_id))
        ).scalars().all()
        assert len(takes) == 2
        for take in takes:
            asset = await db.get(Asset, take.asset_id)
            assert asset is not None
            Path(storage.resolve_safe_path(asset.storage_rel_path)).write_bytes(real)


async def test_production_v1_runs_end_to_end_with_the_mock_provider(
    env: Env, real_ffmpeg: None, tmp_path: Path
) -> None:
    project_id = await applied_project(env.client, "Production v1 e2e")
    conn_id = await mock_connection(env.client, "mock-production")
    created = await env.client.post(
        f"/api/v1/projects/{project_id}/workflows", json={"name": "Prod", "template": "production_v1"}
    )
    workflow_id = created.json()["id"]
    nodes = created.json()["nodes"]
    for node in nodes:
        if node["node_id"] == "n_video":
            node["config"]["connection_id"] = conn_id
    saved = await env.client.put(
        f"/api/v1/projects/{project_id}/workflows/{workflow_id}/graph",
        json={"nodes": nodes, "edges": created.json()["edges"], "ui_layout": {}},
    )
    assert saved.status_code == 200, saved.text
    url = runs_url(project_id, workflow_id)

    run = (await confirmed_run(env.client, url)).json()
    assert run["status"] == "waiting_approval", run
    assert run["execution_mode"] == "real"
    assert run["spending_nodes"][0]["provider_type"] == "mock"
    assert await _count(env, GenerationTaskRecord) == 0  # nothing spent before the gate

    approved = await env.client.post(f"{url}/{run['run_id']}/nodes/n_approval/approve")
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "running"
    detail = (await env.client.get(f"{url}/{run['run_id']}")).json()
    task_ids = _nodes(detail)["n_video"]["output_refs"]["task_ids"]
    assert len(task_ids) == 2

    await _drive_tasks_to_terminal(env, task_ids)
    await _replace_take_media_with_real_video(env, project_id, tmp_path)

    assert (await queue_worker.advance_workflow_run({"redis": env.pool}, run["run_id"]))["status"] == "running"
    detail = (await env.client.get(f"{url}/{run['run_id']}")).json()
    nodes_by_id = _nodes(detail)
    assert nodes_by_id["n_timeline"]["state"] == "succeeded"
    assert nodes_by_id["n_timeline"]["output_refs"]["clip_count"] == 2
    export_id = nodes_by_id["n_export"]["output_refs"]["export_id"]
    assert nodes_by_id["n_export"]["state"] == "running"
    assert env.pool.named("process_export_job")[-1][0] == (export_id,)

    rendered = await queue_worker.process_export_job({"redis": env.pool}, export_id)
    assert rendered["state"] == "succeeded", rendered
    assert (await queue_worker.advance_workflow_run({"redis": env.pool}, run["run_id"]))["status"] == "succeeded"

    final = (await env.client.get(f"{url}/{run['run_id']}")).json()
    assert final["status"] == "succeeded"
    assert {n["state"] for n in final["node_executions"]} == {"succeeded"}
    assert _nodes(final)["n_export"]["output_refs"]["asset_id"] == rendered["output_asset_id"]
    download = await env.client.get(f"/api/v1/assets/{rendered['output_asset_id']}/download")
    assert download.status_code == 200
    assert download.content[4:8] == b"ftyp"
