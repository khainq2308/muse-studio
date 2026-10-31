"""Project duplication with content (``POST /api/v1/projects/{id}/duplicate``, ``include_content``).

Without the option only the settings are copied (unchanged behaviour). With it, the Story Bible,
script revisions, scenes and shots are copied with new ids and remapped references; reference
images used by Story Bible entries and shots are stored again under the new project (re-hashed),
so the copy is self-contained. Takes, generated media, tasks, exports, timelines and workflow
runs are never copied, and the original project is left untouched.
"""

from __future__ import annotations

import os
import tempfile
import uuid
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_duplicate_content_test_"))

from muse_orchestrator.core.config import settings  # noqa: E402
from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import (  # noqa: E402
    Asset,
    AuditEvent,
    Base,
    GenerationTaskRecord,
    ProviderConnection,
    QueueTaskState,
    SceneRecord,
    ShotGenerationState,
    ShotRecord,
    ShotTakeRecord,
    StoryBibleEntry,
)

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"duplicate-reference-" + uuid.uuid4().hex.encode()
MP4 = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 32

SCRIPT = """
SCENE 1: Harbor at dawn
SHOT 1: Sailor waves
- Character: Sailor
- Action: Waves at the boat
- Duration: 4

SHOT 2: Boat leaves
- Character: Sailor
- Action: Boat leaves the harbor
- Duration: 5
"""

DRAFT_SCRIPT = SCRIPT + "\nSHOT 3: Gulls\n- Action: Gulls circle\n- Duration: 3\n"


@pytest.fixture()
async def harness():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as ac:
        yield ac, session_factory
    app.dependency_overrides.clear()
    await engine.dispose()


async def _project(client: AsyncClient, name: str) -> str:
    response = await client.post("/api/v1/projects", json={"name": name, "fps": 30})
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _upload_png(client: AsyncClient, project_id: str, content: bytes = PNG) -> str:
    response = await client.post(
        "/api/v1/assets/upload",
        data={"project_id": project_id, "asset_type": "reference", "is_locked_reference": "true"},
        files={"file": ("sailor.png", content, "image/png")},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _rows(session_factory, model, project_id: str):
    async with session_factory() as session:
        return list(
            (await session.execute(select(model).where(model.project_id == project_id))).scalars().all()
        )


async def _seed_original(client: AsyncClient, session_factory) -> dict:
    """A project with a Story Bible, two revisions, scenes, shots and generated history."""
    project_id = await _project(client, "Harbor")
    applied = await client.post(
        f"/api/v1/projects/{project_id}/scripts/import",
        json={"raw_content": SCRIPT, "auto_apply_proposal": True},
    )
    assert applied.status_code == 201, applied.text
    draft = await client.post(
        f"/api/v1/projects/{project_id}/scripts/import", json={"raw_content": DRAFT_SCRIPT}
    )
    assert draft.status_code == 201, draft.text

    reference_id = await _upload_png(client, project_id)
    bible = (await client.get(f"/api/v1/projects/{project_id}/story-bible")).json()
    sailor = next(entry for entry in bible if entry["entry_type"] == "character")
    upsert = await client.post(
        f"/api/v1/projects/{project_id}/story-bible",
        json={
            "entry_type": "character",
            "code_name": sailor["code_name"],
            "display_name": sailor["display_name"],
            "immutable_traits": "red scarf",
            "reference_asset_ids": [reference_id],
            "requires_reference_lock": True,
        },
    )
    assert upsert.status_code == 201, upsert.text

    shots = (await client.get(f"/api/v1/projects/{project_id}/shots")).json()
    assert len(shots) == 2
    shot1, shot2 = shots
    patched = await client.patch(
        f"/api/v1/projects/{project_id}/shots/{shot1['id']}",
        json={"reference_asset_ids": [reference_id]},
    )
    assert patched.status_code == 200, patched.text
    chained = await client.patch(
        f"/api/v1/projects/{project_id}/shots/{shot2['id']}",
        json={"continuity_mode": "frame_chain", "previous_shot_id": shot1["id"]},
    )
    assert chained.status_code == 200, chained.text

    # Generated history the copy must not carry: a task, a take with a video and frames.
    async with session_factory() as session:
        connection = ProviderConnection(
            id=f"con_{uuid.uuid4().hex[:10]}", name=f"mock-{uuid.uuid4().hex[:6]}",
            provider_type="mock", base_url="http://127.0.0.1:9",
        )
        session.add(connection)
        await session.flush()
        video = Asset(
            id=f"ast_{uuid.uuid4().hex[:10]}", project_id=project_id, shot_id=shot1["id"],
            asset_type="video", filename="take.mp4", storage_rel_path=f"{project_id}/x/take.mp4",
            mime_type="video/mp4", size_bytes=len(MP4), sha256="0" * 64,
        )
        frame = Asset(
            id=f"ast_{uuid.uuid4().hex[:10]}", project_id=project_id, shot_id=shot1["id"],
            asset_type="frame", filename="last.png", storage_rel_path=f"{project_id}/x/last.png",
            mime_type="image/png", size_bytes=len(PNG), sha256="1" * 64,
        )
        session.add_all([video, frame])
        await session.flush()
        task = GenerationTaskRecord(
            id=f"tsk_{uuid.uuid4().hex[:10]}", project_id=project_id, shot_id=shot1["id"],
            connection_id=connection.id, model_id="muse-video-mock-v1",
            idempotency_key=f"dup-test-{uuid.uuid4().hex}", state=QueueTaskState.SUCCEEDED,
        )
        session.add(task)
        await session.flush()
        take = ShotTakeRecord(
            id=f"tke_{uuid.uuid4().hex[:10]}", project_id=project_id, shot_id=shot1["id"],
            take_number=1, task_id=task.id, asset_id=video.id, last_frame_asset_id=frame.id,
            model_id="muse-video-mock-v1", prompt_hash="h", is_selected=True,
        )
        session.add(take)
        await session.flush()
        row1 = await session.get(ShotRecord, shot1["id"])
        row1.selected_take_id = take.id
        row1.last_frame_asset_id = frame.id
        row1.generation_state = ShotGenerationState.SUCCEEDED
        row2 = await session.get(ShotRecord, shot2["id"])
        row2.first_frame_asset_id = frame.id
        row2.first_frame_qc = {"state": "done", "verdict": "review", "asset_id": frame.id}
        await session.commit()

    return {"project_id": project_id, "reference_id": reference_id, "frame_id": frame.id}


async def _snapshot(client: AsyncClient, project_id: str) -> dict:
    return {
        "bible": (await client.get(f"/api/v1/projects/{project_id}/story-bible")).json(),
        "shots": (await client.get(f"/api/v1/projects/{project_id}/shots")).json(),
        "revisions": (await client.get(f"/api/v1/projects/{project_id}/script-revisions")).json(),
    }


async def test_settings_only_duplicate_is_unchanged_by_default(harness) -> None:
    client, session_factory = harness
    seeded = await _seed_original(client, session_factory)

    response = await client.post(f"/api/v1/projects/{seeded['project_id']}/duplicate")
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["name"] == "Harbor (Copy)"
    assert body["fps"] == 30
    assert body["include_content"] is False
    assert body["copied"] == {
        "story_bible_entries": 0,
        "script_revisions": 0,
        "scenes": 0,
        "shots": 0,
        "reference_assets": 0,
        "references_dropped": 0,
    }
    copy_id = body["id"]
    assert await _rows(session_factory, StoryBibleEntry, copy_id) == []
    assert await _rows(session_factory, ShotRecord, copy_id) == []
    assert await _rows(session_factory, Asset, copy_id) == []

    explicit = await client.post(
        f"/api/v1/projects/{seeded['project_id']}/duplicate", json={"include_content": False}
    )
    assert explicit.status_code == 201, explicit.text
    assert await _rows(session_factory, ShotRecord, explicit.json()["id"]) == []


async def test_duplicate_with_content_copies_and_remaps_without_generated_history(harness) -> None:
    client, session_factory = harness
    seeded = await _seed_original(client, session_factory)
    original_id = seeded["project_id"]
    before = await _snapshot(client, original_id)

    response = await client.post(
        f"/api/v1/projects/{original_id}/duplicate", json={"include_content": True}
    )
    assert response.status_code == 201, response.text
    body = response.json()
    copy_id = body["id"]
    assert copy_id != original_id
    assert body["include_content"] is True
    assert body["copied"] == {
        "story_bible_entries": len(before["bible"]),
        "script_revisions": 2,
        "scenes": 1,
        "shots": 2,
        "reference_assets": 1,
        "references_dropped": 0,
    }

    # Reference image: stored again under the copy, re-hashed (same bytes), its own file.
    copy_assets = await _rows(session_factory, Asset, copy_id)
    assert len(copy_assets) == 1
    copied_ref = copy_assets[0]
    async with session_factory() as session:
        original_ref = await session.get(Asset, seeded["reference_id"])
    assert copied_ref.id != original_ref.id
    assert copied_ref.sha256 == original_ref.sha256
    assert copied_ref.storage_rel_path != original_ref.storage_rel_path
    assert copied_ref.storage_rel_path.startswith(f"{copy_id}/")
    assert copied_ref.mime_type == "image/png"
    assert copied_ref.is_locked_reference is True
    stored = Path(settings.media_root).resolve() / copied_ref.storage_rel_path
    assert stored.read_bytes() == PNG

    after = await _snapshot(client, copy_id)
    # Story Bible: same entries, new ids, references point at the copied asset.
    assert sorted(e["code_name"] for e in after["bible"]) == sorted(e["code_name"] for e in before["bible"])
    assert not {e["id"] for e in after["bible"]} & {e["id"] for e in before["bible"]}
    locked = next(e for e in after["bible"] if e["requires_reference_lock"])
    assert locked["reference_asset_ids"] == [copied_ref.id]
    assert locked["immutable_traits"] == "red scarf"

    # Script revisions: all of them (applied and draft), same content and version numbers.
    assert [(r["version_number"], r["raw_content"], r["is_approved"]) for r in after["revisions"]] == [
        (r["version_number"], r["raw_content"], r["is_approved"]) for r in before["revisions"]
    ]
    assert not {r["id"] for r in after["revisions"]} & {r["id"] for r in before["revisions"]}

    # Scenes and shots: new ids, links remapped inside the copy, no generated state.
    copy_scenes = {scene.id for scene in await _rows(session_factory, SceneRecord, copy_id)}
    original_scenes = {scene.id for scene in await _rows(session_factory, SceneRecord, original_id)}
    assert len(copy_scenes) == 1 and not copy_scenes & original_scenes
    shots = after["shots"]
    assert [s["title"] for s in shots] == [s["title"] for s in before["shots"]]
    assert not {s["id"] for s in shots} & {s["id"] for s in before["shots"]}
    assert {s["scene_id"] for s in shots} == copy_scenes
    shot1, shot2 = shots
    assert shot1["reference_asset_ids"] == [copied_ref.id]
    assert shot2["previous_shot_id"] == shot1["id"]
    assert shot1["next_shot_id"] in (None, shot2["id"])
    assert shot2["continuity_mode"] == "frame_chain"
    assert shot1["prompt_hash"] == before["shots"][0]["prompt_hash"]
    for shot in shots:
        assert shot["selected_take_id"] is None
        assert shot["last_frame_asset_id"] is None
        assert shot["first_frame_asset_id"] is None
        assert shot["first_frame_qc"] is None
        assert shot["generation_state"] == "not_started"

    # Nothing generated is copied.
    assert await _rows(session_factory, ShotTakeRecord, copy_id) == []
    assert await _rows(session_factory, GenerationTaskRecord, copy_id) == []

    # The original is untouched.
    assert await _snapshot(client, original_id) == before
    assert len(await _rows(session_factory, ShotTakeRecord, original_id)) == 1

    async with session_factory() as session:
        audits = (
            await session.execute(select(AuditEvent).where(AuditEvent.action == "project.duplicate"))
        ).scalars().all()
    assert [(a.target_id, a.details_redacted["include_content"]) for a in audits] == [(copy_id, True)]


async def test_references_outside_the_project_or_missing_on_disk_are_dropped(harness) -> None:
    client, session_factory = harness
    seeded = await _seed_original(client, session_factory)
    original_id = seeded["project_id"]
    other_id = await _project(client, "Other")
    foreign_id = await _upload_png(client, other_id, PNG + b"foreign")
    missing_id = await _upload_png(client, original_id, PNG + b"missing")
    async with session_factory() as session:
        missing = await session.get(Asset, missing_id)
        (Path(settings.media_root).resolve() / missing.storage_rel_path).unlink()
        entry = (
            await session.execute(
                select(StoryBibleEntry).where(
                    StoryBibleEntry.project_id == original_id,
                    StoryBibleEntry.requires_reference_lock.is_(True),
                )
            )
        ).scalar_one()
        # Bypass the API's project check to simulate legacy/foreign data.
        entry.reference_asset_ids = [seeded["reference_id"], foreign_id, missing_id, "ast_nope"]
        await session.commit()

    response = await client.post(
        f"/api/v1/projects/{original_id}/duplicate", json={"include_content": True}
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["copied"]["reference_assets"] == 1
    assert body["copied"]["references_dropped"] == 3
    copy_assets = await _rows(session_factory, Asset, body["id"])
    assert len(copy_assets) == 1
    bible = (await client.get(f"/api/v1/projects/{body['id']}/story-bible")).json()
    locked = next(e for e in bible if e["requires_reference_lock"])
    assert locked["reference_asset_ids"] == [copy_assets[0].id]
    # The other project's asset was neither copied nor referenced.
    assert len(await _rows(session_factory, Asset, other_id)) == 1


async def test_duplicate_with_content_of_a_missing_project_is_404(harness) -> None:
    client, _ = harness
    response = await client.post(
        "/api/v1/projects/proj_missing/duplicate", json={"include_content": True}
    )
    assert response.status_code == 404
    assert response.json()["category"] == "not_found"


@pytest.mark.parametrize("payload", [{"include_content": [1]}, {"include_content": True, "extra": 1}])
async def test_duplicate_rejects_malformed_options(harness, payload: dict) -> None:
    client, session_factory = harness
    project_id = await _project(client, "Strict")
    response = await client.post(f"/api/v1/projects/{project_id}/duplicate", json=payload)
    assert response.status_code == 422, response.text


async def test_duplicate_requires_the_admin_token(harness, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = harness
    project_id = await _project(client, "Auth")
    monkeypatch.setattr(settings, "studio_admin_token", "dup-admin-token-0123456789")
    response = await client.post(
        f"/api/v1/projects/{project_id}/duplicate", json={"include_content": True}
    )
    assert response.status_code == 401


def test_duplicate_contract_is_typed_in_openapi() -> None:
    spec = app.openapi()
    operation = spec["paths"]["/api/v1/projects/{project_id}/duplicate"]["post"]
    assert operation["responses"]["201"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ProjectDuplicateOut"
    }
    body = operation["requestBody"]
    assert body.get("required") is not True
    schemas = spec["components"]["schemas"]
    assert schemas["ProjectDuplicateIn"]["properties"]["include_content"]["type"] == "boolean"
    copied = schemas["ProjectDuplicateCopiedOut"]
    assert set(copied["required"]) == {
        "story_bible_entries", "script_revisions", "scenes", "shots", "reference_assets", "references_dropped",
    }
