from __future__ import annotations
import os
import tempfile
import pytest
from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession

_TEMP_MEDIA_DIR = tempfile.mkdtemp(prefix="muse_m3_test_")
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///:memory:"
os.environ["MEDIA_ROOT"] = _TEMP_MEDIA_DIR

from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.models.domain import Base  # noqa: E402
from tests.workflow_support import APPLIED_SCRIPT, confirmed_run  # noqa: E402


@pytest.fixture()
async def client():
    test_engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with test_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    TestSessionLocal = async_sessionmaker(
        bind=test_engine, class_=AsyncSession, expire_on_commit=False
    )

    async def override_get_db():
        async with TestSessionLocal() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://testserver"
    ) as ac:
        yield ac
    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_m3_workflow_canvas_approval_gate_and_selective_cache_invalidation(
    client: AsyncClient,
):
    # 1. Tạo Project & Khởi tạo Workflow mẫu 7 bước của M3
    p_res = await client.post(
        "/api/v1/projects", json={"name": "M3 Workflow Film Project"}
    )
    proj_id = p_res.json()["id"]
    # Real executors verify the APPLIED project state, so apply a script first.
    imported = await client.post(
        f"/api/v1/projects/{proj_id}/scripts/import",
        json={"raw_content": APPLIED_SCRIPT, "auto_apply_proposal": True},
    )
    assert imported.status_code in (200, 201), imported.text

    wf_res = await client.post(
        f"/api/v1/projects/{proj_id}/workflows",
        json={"name": "Main Production DAG", "use_default_m3_template": True},
    )
    assert wf_res.status_code == 201
    wf_data = wf_res.json()
    wf_id = wf_data["id"]
    assert len(wf_data["execution_order"]) == 7
    assert wf_data["nodes"][0]["config"]["source"] == "project_latest_script"
    assert wf_data["edges"][0]["edge_id"] == "e1"

    # Dry-run phải trả contract riêng và không thực thi node.
    dry_run_res = await client.post(
        f"/api/v1/projects/{proj_id}/workflows/{wf_id}/runs",
        json={"run_mode": "dry_run"},
    )
    assert dry_run_res.status_code == 201
    dry_run = dry_run_res.json()
    assert dry_run["run_mode"] == "dry_run"
    assert dry_run["execution_mode"] == "planning_only"
    assert len(dry_run["execution_plan_order"]) == 7
    assert len(dry_run["cache_keys"]) == 7

    # 2. Chạy Workflow lần 1 -> Phải thực thi 6 bước đầu và dừng tại bước 7 (ManualApproval)
    run1_res = await confirmed_run(
        client, f"/api/v1/projects/{proj_id}/workflows/{wf_id}/runs", {"run_mode": "full"}
    )
    assert run1_res.status_code == 201
    run1 = run1_res.json()
    assert run1["status"] == "waiting_approval"
    states_by_id = {n["node_id"]: n["state"] for n in run1["node_executions"]}
    assert states_by_id["n_prompt"] == "succeeded"
    assert states_by_id["n_approval"] == "waiting_approval"
    # Every node of the default template now has a real executor (or is the gate).
    assert run1["execution_mode"] == "real"
    prompt_execution = next(
        n for n in run1["node_executions"] if n["node_id"] == "n_prompt"
    )
    assert prompt_execution["output_refs"]["status"] == "verified"
    assert prompt_execution["output_refs"]["execution_kind"] == "deterministic"
    assert "placeholder" not in prompt_execution["output_refs"]
    assert len(prompt_execution["output_refs"]["prompt_hashes"]) == 2

    # 3. Đạo diễn bấm Approve tại cổng n_approval -> Run chuyển sang succeeded
    app_res = await client.post(
        f"/api/v1/projects/{proj_id}/workflows/{wf_id}/runs/{run1['run_id']}/nodes/n_approval/approve"
    )
    assert app_res.status_code == 200
    assert app_res.json()["status"] == "succeeded"
    assert app_res.json()["execution_mode"] == "real"
    assert len(app_res.json()["node_executions"]) == 7

    # 4. Kéo thả vị trí UI Layout trên Canvas -> Không được làm mất Cache!
    layout_res = await client.patch(
        f"/api/v1/projects/{proj_id}/workflows/{wf_id}/layout",
        json={"ui_layout": {"n_script_in": {"x": 500, "y": 300}}},
    )
    assert layout_res.status_code == 200
    assert layout_res.json()["ui_layout_saved"] is True

    # 5. Chạy lại Workflow lần 2 (không sửa logic) -> Cả 7 node đều phải Cache Hit (state = skipped)
    run2_res = await confirmed_run(
        client, f"/api/v1/projects/{proj_id}/workflows/{wf_id}/runs", {"run_mode": "full"}
    )
    run2 = run2_res.json()
    # BUG-003: ManualApproval is never served from cache. Every upstream node is a cache
    # hit, but the gate must ask the operator again on each run.
    assert run2["status"] == "waiting_approval"
    run2_by_id = {n["node_id"]: n for n in run2["node_executions"]}
    assert all(
        n["cache_hit"] is True and n["state"] == "skipped"
        for nid, n in run2_by_id.items()
        if nid != "n_approval"
    )
    assert run2_by_id["n_approval"]["cache_hit"] is False
    assert run2_by_id["n_approval"]["state"] == "waiting_approval"

    # 6. Sửa cấu hình của node thứ 5 (n_shots: đổi default_duration từ 5.0 sang 8.0)
    # -> 4 node đầu tiên (n_script_in, n_analyze, n_bible, n_scenes) PHẢI giữ nguyên Cache Hit (skipped)
    # -> Chỉ có n_shots, n_prompt, n_approval bị đổi Merkle Hash và phải chạy mới!
    modified_nodes = wf_data["nodes"]
    for nd in modified_nodes:
        if nd["node_id"] == "n_shots":
            nd["config"] = {"default_duration": 8.0}

    upd_res = await client.put(
        f"/api/v1/projects/{proj_id}/workflows/{wf_id}/graph",
        json={"nodes": modified_nodes, "edges": wf_data["edges"], "ui_layout": {}},
    )
    assert upd_res.status_code == 200
    assert upd_res.json()["current_version"] == 2

    run3_res = await confirmed_run(
        client, f"/api/v1/projects/{proj_id}/workflows/{wf_id}/runs", {"run_mode": "full"}
    )
    run3 = run3_res.json()
    exec_map = {n["node_id"]: n for n in run3["node_executions"]}

    # 4 node upstream dùng lại cache
    for upstream_id in ["n_script_in", "n_analyze", "n_bible", "n_scenes"]:
        assert exec_map[upstream_id]["cache_hit"] is True
        assert exec_map[upstream_id]["state"] == "skipped"

    # Node bị sửa và các node downstream của nó chạy mới (cache_hit = False)
    assert exec_map["n_shots"]["cache_hit"] is False
    assert exec_map["n_shots"]["state"] == "succeeded"
    assert exec_map["n_prompt"]["cache_hit"] is False
    assert exec_map["n_prompt"]["state"] == "succeeded"
    assert exec_map["n_approval"]["cache_hit"] is False
    assert exec_map["n_approval"]["state"] == "waiting_approval"


@pytest.mark.asyncio
async def test_m3_workflow_get_persistence_and_project_scoping(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    from muse_orchestrator.core.config import settings

    p1 = (await client.post("/api/v1/projects", json={"name": "Project 1"})).json()[
        "id"
    ]
    p2 = (await client.post("/api/v1/projects", json={"name": "Project 2"})).json()[
        "id"
    ]

    # Chưa có workflow -> 404; project không tồn tại -> 404
    assert (await client.get(f"/api/v1/projects/{p1}/workflows")).status_code == 404
    assert (
        await client.get("/api/v1/projects/proj_missing/workflows")
    ).status_code == 404

    # Tạo workflow v1 và lưu layout tuỳ chỉnh
    created_res = await client.post(
        f"/api/v1/projects/{p1}/workflows",
        json={"name": "Persisted Pipeline", "use_default_m3_template": True},
    )
    assert created_res.status_code == 201
    wf_id = created_res.json()["id"]

    await client.patch(
        f"/api/v1/projects/{p1}/workflows/{wf_id}/layout",
        json={"ui_layout": {"n_script_in": {"x": 320, "y": 480}}},
    )

    # Đọc lại theo project (latest) và theo workflow_id
    latest_res = await client.get(f"/api/v1/projects/{p1}/workflows")
    assert latest_res.status_code == 200
    latest = latest_res.json()
    assert latest["id"] == wf_id
    assert latest["name"] == "Persisted Pipeline"
    assert latest["current_version"] == 1
    assert latest["ui_layout"] == {"n_script_in": {"x": 320, "y": 480}}
    assert len(latest["nodes"]) == 7

    by_id_res = await client.get(f"/api/v1/projects/{p1}/workflows/{wf_id}")
    assert by_id_res.status_code == 200
    assert by_id_res.json() == latest

    # Không đọc được workflow của project khác
    assert (
        await client.get(f"/api/v1/projects/{p2}/workflows/{wf_id}")
    ).status_code == 404

    # Bật studio_admin_token -> 401 khi thiếu header
    monkeypatch.setattr(settings, "studio_admin_token", "secret-admin-token")
    assert (await client.get(f"/api/v1/projects/{p1}/workflows")).status_code == 401
    assert (
        await client.get(f"/api/v1/projects/{p1}/workflows/{wf_id}")
    ).status_code == 401
    authed = await client.get(
        f"/api/v1/projects/{p1}/workflows",
        headers={"X-Studio-Admin-Token": "secret-admin-token"},
    )
    assert authed.status_code == 200


@pytest.mark.asyncio
async def test_m3_run_history_is_persisted_and_readable_after_reload(client: AsyncClient):
    """The canvas no longer keeps run results only in page state: list + detail routes."""
    proj_id = (await client.post("/api/v1/projects", json={"name": "History"})).json()["id"]
    await client.post(
        f"/api/v1/projects/{proj_id}/scripts/import",
        json={"raw_content": APPLIED_SCRIPT, "auto_apply_proposal": True},
    )
    wf_id = (await client.post(f"/api/v1/projects/{proj_id}/workflows", json={})).json()["id"]
    runs = f"/api/v1/projects/{proj_id}/workflows/{wf_id}/runs"
    run = (await confirmed_run(client, runs, {"run_mode": "full"})).json()
    approved = await client.post(f"{runs}/{run['run_id']}/nodes/n_approval/approve")
    assert approved.status_code == 200, approved.text

    history = (await client.get(runs)).json()
    assert [item["run_id"] for item in history] == [run["run_id"]]
    assert history[0]["status"] == "succeeded"
    detail = (await client.get(f"{runs}/{run['run_id']}")).json()
    gate = next(n for n in detail["node_executions"] if n["node_id"] == "n_approval")
    assert gate["state"] == "succeeded"
    assert gate["output_refs"]["execution_kind"] == "approval"
    assert detail["finished_at"] is not None
