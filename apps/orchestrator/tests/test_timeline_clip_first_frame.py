"""Timeline clips expose the take's extracted FIRST frame next to the last frame.

The studio used ``last_frame_asset_id`` as the poster of a clip that starts at 00:00, showing a
frame ~4 s into the shot. ``first_frame_asset_id`` is the clip's take opening frame (ADR-008: not
the shot conditioning input). Sequences stored before the field existed are back-filled at read time.
"""
# The `client` fixture is imported from test_m6_timeline_and_export; parameters reuse its name.
# ruff: noqa: F811
from __future__ import annotations

import copy

import pytest
from httpx import AsyncClient

from muse_orchestrator.core.database import get_db
from muse_orchestrator.main import app
from muse_orchestrator.models.domain import ShotTakeRecord, TimelineSequenceRecord
from tests.test_m6_timeline_and_export import TIMELINE_SCRIPT, client  # noqa: F401


async def _with_session():
    override = app.dependency_overrides[get_db]
    gen = override()
    session = await gen.__anext__()
    return session, gen


async def _close(gen) -> None:
    await gen.aclose()


async def _rendered_project(client: AsyncClient) -> tuple[str, list[dict]]:
    pid = (await client.post("/api/v1/projects", json={"name": "First frame"})).json()["id"]
    cid = (
        await client.post(
            "/api/v1/connections",
            json={"name": f"mock-ff-{pid}", "provider_type": "mock", "base_url": "http://localhost:8080", "max_concurrency": 4},
        )
    ).json()["id"]
    await client.post(f"/api/v1/projects/{pid}/scripts/import", json={"raw_content": TIMELINE_SCRIPT, "auto_apply_proposal": True})
    await client.post(f"/api/v1/projects/{pid}/batch/launch", json={"connection_id": cid})
    for _ in range(5):
        await client.post(f"/api/v1/projects/{pid}/batch/tick")
    shots = (await client.get(f"/api/v1/projects/{pid}/shots")).json()
    assert all(s["selected_take_id"] for s in shots)
    return pid, shots


async def _take_frames(take_id: str) -> tuple[str | None, str | None]:
    session, gen = await _with_session()
    try:
        take = await session.get(ShotTakeRecord, take_id)
        return take.first_frame_asset_id, take.last_frame_asset_id
    finally:
        await _close(gen)


async def test_assemble_and_get_expose_take_first_frame(client: AsyncClient) -> None:
    pid, shots = await _rendered_project(client)
    first, last = await _take_frames(shots[0]["selected_take_id"])
    assert first and last and first != last

    assembled = await client.post(f"/api/v1/projects/{pid}/timeline/assemble", json={"name": "Cut"})
    assert assembled.status_code == 201, assembled.text
    clip = assembled.json()["manifest"]["video_clips"][0]
    assert clip["first_frame_asset_id"] == first
    assert clip["last_frame_asset_id"] == last

    latest = (await client.get(f"/api/v1/projects/{pid}/timeline")).json()
    got = latest["manifest"]["video_clips"][0]
    assert got["first_frame_asset_id"] == first
    assert got["last_frame_asset_id"] == last


async def test_custom_clips_first_frame_follows_take_and_is_none_without_one(client: AsyncClient) -> None:
    pid, shots = await _rendered_project(client)
    take_a, take_b = shots[0]["selected_take_id"], shots[1]["selected_take_id"]
    first_a, _ = await _take_frames(take_a)

    session, gen = await _with_session()
    try:
        take = await session.get(ShotTakeRecord, take_b)
        take.first_frame_asset_id = None
        await session.commit()
    finally:
        await _close(gen)

    res = await client.post(
        f"/api/v1/projects/{pid}/timeline/assemble",
        json={
            "name": "Custom",
            "custom_clips": [
                {"shot_id": shots[0]["id"], "take_id": take_a, "order_index": 1, "start_time_seconds": 0.0,
                 "source_duration_seconds": 4.0, "trim_start_seconds": 0.0, "trim_end_seconds": 0.0,
                 "transition_type": "hard_cut"},
                {"shot_id": shots[1]["id"], "take_id": take_b, "order_index": 2, "start_time_seconds": 4.0,
                 "source_duration_seconds": 6.0, "trim_start_seconds": 0.0, "trim_end_seconds": 0.0,
                 "transition_type": "hard_cut"},
            ],
        },
    )
    assert res.status_code == 201, res.text
    clips = res.json()["manifest"]["video_clips"]
    assert clips[0]["first_frame_asset_id"] == first_a
    assert clips[1]["first_frame_asset_id"] is None


async def test_custom_clip_cannot_leak_first_frame_of_another_project(client: AsyncClient) -> None:
    _, shots = await _rendered_project(client)
    other = (await client.post("/api/v1/projects", json={"name": "Other"})).json()["id"]
    res = await client.post(
        f"/api/v1/projects/{other}/timeline/assemble",
        json={
            "name": "Leak",
            "custom_clips": [
                {"take_id": shots[0]["selected_take_id"], "order_index": 1, "start_time_seconds": 0.0,
                 "source_duration_seconds": 4.0, "trim_start_seconds": 0.0, "trim_end_seconds": 0.0,
                 "transition_type": "hard_cut"}
            ],
        },
    )
    assert res.status_code == 422
    assert "first_frame_asset_id" not in res.text


async def test_legacy_stored_manifest_is_backfilled_with_first_frame(client: AsyncClient) -> None:
    pid, shots = await _rendered_project(client)
    first, last = await _take_frames(shots[0]["selected_take_id"])
    seq_id = (await client.post(f"/api/v1/projects/{pid}/timeline/assemble", json={"name": "Old"})).json()["sequence_id"]

    # Simulate a sequence stored before the field existed: no first_frame key in the manifest.
    session, gen = await _with_session()
    try:
        seq = await session.get(TimelineSequenceRecord, seq_id)
        manifest = copy.deepcopy(seq.manifest_json)
        for clip in manifest["video_clips"]:
            clip.pop("first_frame_asset_id", None)
        seq.manifest_json = manifest
        await session.commit()
    finally:
        await _close(gen)

    got = (await client.get(f"/api/v1/projects/{pid}/timeline")).json()["manifest"]["video_clips"]
    assert got[0]["first_frame_asset_id"] == first
    assert got[0]["last_frame_asset_id"] == last
    # Existing fields stay untouched for clients that ignore the new one.
    assert got[0]["asset_id"] and got[0]["order_index"] == 1


async def test_legacy_manifest_clip_without_take_gets_none(client: AsyncClient) -> None:
    pid, _ = await _rendered_project(client)
    seq_id = (await client.post(f"/api/v1/projects/{pid}/timeline/assemble", json={"name": "Old"})).json()["sequence_id"]
    session, gen = await _with_session()
    try:
        seq = await session.get(TimelineSequenceRecord, seq_id)
        manifest = copy.deepcopy(seq.manifest_json)
        for clip in manifest["video_clips"]:
            clip.pop("first_frame_asset_id", None)
            clip["take_id"] = "tke_deleted"
        seq.manifest_json = manifest
        await session.commit()
    finally:
        await _close(gen)
    got = (await client.get(f"/api/v1/projects/{pid}/timeline")).json()["manifest"]["video_clips"]
    assert all(c["first_frame_asset_id"] is None for c in got)


async def test_legacy_backfill_ignores_take_of_another_project(client: AsyncClient) -> None:
    pid, _ = await _rendered_project(client)
    _, foreign_shots = await _rendered_project(client)
    seq_id = (await client.post(f"/api/v1/projects/{pid}/timeline/assemble", json={"name": "Old"})).json()["sequence_id"]
    session, gen = await _with_session()
    try:
        seq = await session.get(TimelineSequenceRecord, seq_id)
        manifest = copy.deepcopy(seq.manifest_json)
        for clip in manifest["video_clips"]:
            clip.pop("first_frame_asset_id", None)
            clip["take_id"] = foreign_shots[0]["selected_take_id"]
        seq.manifest_json = manifest
        await session.commit()
    finally:
        await _close(gen)
    got = (await client.get(f"/api/v1/projects/{pid}/timeline")).json()["manifest"]["video_clips"]
    assert all(c["first_frame_asset_id"] is None for c in got)


@pytest.mark.parametrize("schema", ["TimelineClipOut"])
def test_openapi_declares_nullable_first_frame(schema: str) -> None:
    props = app.openapi()["components"]["schemas"][schema]["properties"]
    assert props["first_frame_asset_id"]["anyOf"] == [{"type": "string"}, {"type": "null"}]
