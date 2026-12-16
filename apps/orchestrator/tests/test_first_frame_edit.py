"""Editing a shot's first frame with one sentence (services/frame_edit.py): the current frame goes
back as the first reference, a region as a red box on a copy; the result replaces the first frame."""
from __future__ import annotations

import io

import pytest
from httpx import ASGITransport, AsyncClient
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from tests.test_reference_images import DONE, FakeImageProvider, _Pool, _run, _setup, _shots
from muse_orchestrator.core.database import get_db
from muse_orchestrator.main import app
from muse_orchestrator.models.domain import Asset, Base
from muse_orchestrator.services.frame_edit import Region, first_frame_edit_prompt, mark_region


def _frame(width: int = 64, height: int = 36) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), (20, 40, 80)).save(buf, "PNG")
    return buf.getvalue()


# --- pure --------------------------------------------------------------------------------------


def test_the_prompt_keeps_the_frame_and_names_the_one_change() -> None:
    plain = first_frame_edit_prompt("  close   the umbrella ", marked=False)
    assert "Redraw Image 1 as the same picture" in plain
    assert "Change only this: close the umbrella." in plain
    assert "Image 2" not in plain
    assert "red box" in first_frame_edit_prompt("close the umbrella", marked=True)


def test_a_region_is_boxed_in_red_on_a_copy() -> None:
    marked = Image.open(io.BytesIO(mark_region(_frame(), Region(0.25, 0.25, 0.5, 0.5))))
    assert marked.size == (64, 36)
    assert marked.getpixel((16, 18))[0] > 200  # on the left edge of the box
    assert marked.getpixel((32, 18)) == (20, 40, 80)  # inside, untouched
    with pytest.raises(ValueError):
        mark_region(_frame(), Region(0.99, 0.99, 0.5, 0.5))


# --- API ---------------------------------------------------------------------------------------


@pytest.fixture()
async def env(tmp_path):
    # As in test_reference_images: a file database, so the worker and the API use separate connections.
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'frame_edit.sqlite3'}", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with maker() as session:
            yield session

    previous_pool = getattr(app.state, "arq_pool", None)
    app.state.arq_pool = _Pool()
    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield client, maker, app.state.arq_pool
    finally:
        app.dependency_overrides.clear()
        app.state.arq_pool = previous_pool
        await engine.dispose()


async def _shot_with_first_frame(client, maker, pid: str, cid: str) -> dict:
    shot = next(s for s in await _shots(client, pid) if s["continuity_mode"] != "frame_chain")
    job = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                             json={"connection_id": cid})).json()
    provider = FakeImageProvider([DONE])
    provider.repeat = _frame()
    assert await _run(maker, job["id"], provider) == "succeeded"
    return next(s for s in await _shots(client, pid) if s["id"] == shot["id"])


async def test_an_edit_sends_the_frame_and_a_boxed_copy_and_replaces_the_first_frame(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_first_frame(client, maker, pid, cid)
    before = shot["first_frame_asset_id"]

    response = await client.post(
        f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image/edit",
        json={"connection_id": cid, "instruction": "close the umbrella in her hand",
              "region": {"x": 0.2, "y": 0.2, "w": 0.4, "h": 0.5}},
    )
    assert response.status_code == 202, response.text
    job = response.json()
    assert job["target_kind"] == "shot_first_frame" and job["target_id"] == shot["id"]
    assert job["reference_asset_ids"][0] == before and len(job["reference_asset_ids"]) == 2
    assert "Change only this: close the umbrella in her hand." in job["prompt"]
    async with maker() as session:
        marked = await session.get(Asset, job["reference_asset_ids"][1])
        assert marked is not None and marked.shot_id == shot["id"] and marked.mime_type == "image/png"

    assert await _run(maker, job["id"], FakeImageProvider([DONE])) == "succeeded"
    after = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])
    assert after["first_frame_asset_id"] not in (None, before)


async def test_a_plain_edit_sends_only_the_frame(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_first_frame(client, maker, pid, cid)
    job = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image/edit",
                             json={"connection_id": cid, "instruction": "make it raining harder"})).json()
    assert job["reference_asset_ids"] == [shot["first_frame_asset_id"]]
    assert "red box" not in job["prompt"]


async def test_an_edit_needs_a_first_frame_and_a_sensible_request(env) -> None:
    client, _maker, _pool = env
    pid, cid = await _setup(client)
    shot = next(s for s in await _shots(client, pid)
                if s["continuity_mode"] != "frame_chain" and not s["first_frame_asset_id"])
    base = f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image/edit"
    missing = await client.post(base, json={"connection_id": cid, "instruction": "close the umbrella"})
    assert missing.status_code == 422 and "first_frame_missing" in missing.text
    assert (await client.post(base, json={"connection_id": cid, "instruction": "x"})).status_code == 422
    bad_region = await client.post(base, json={"connection_id": cid, "instruction": "close it",
                                               "region": {"x": 0.1, "y": 0.1, "w": 0, "h": 0.5}})
    assert bad_region.status_code == 422


async def test_a_shots_first_frame_history_is_listed_and_an_old_frame_restored(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_first_frame(client, maker, pid, cid)
    first = shot["first_frame_asset_id"]
    job = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image/edit",
                             json={"connection_id": cid, "instruction": "make it raining harder"})).json()
    assert await _run(maker, job["id"], FakeImageProvider([DONE])) == "succeeded"
    other = next(s for s in await _shots(client, pid) if s["id"] != shot["id"])

    listed = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs",
                               params={"target_kind": "shot_first_frame", "target_id": shot["id"]})).json()
    results = [item["result_asset_id"] for item in listed["items"]]
    assert len(results) == 2 and results[1] == first and all(i["target_id"] == shot["id"] for i in listed["items"])
    none = (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs",
                             params={"target_kind": "shot_first_frame", "target_id": other["id"]})).json()
    assert none["items"] == []

    restored = await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"first_frame_asset_id": first})
    assert restored.status_code == 200, restored.text
    assert next(s for s in await _shots(client, pid) if s["id"] == shot["id"])["first_frame_asset_id"] == first
