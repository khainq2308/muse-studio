"""Series episodes: a new project that keeps the Story Bible, and scripts that reuse its codes.

``POST /api/v1/projects/{id}/duplicate`` with ``story_bible_only`` copies the Story Bible and its
reference images but no script, scenes or shots. A MuseFlow v2 script imported with
``keep_story_bible`` may use the existing character, set and prop codes and style without defining
them; applying it replaces only scenes and shots, so the series' reference images stay.
"""

from __future__ import annotations

import os
import tempfile
import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_series_test_"))

from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import (  # noqa: E402
    Asset,
    Base,
    ScriptRevision,
    ShotRecord,
    StoryBibleEntry,
)
from muse_orchestrator.services.script_normalizer import series_note  # noqa: E402
from muse_orchestrator.services.script_v2 import V2_EXAMPLE, InheritedBible, analyze_v2  # noqa: E402

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"series-reference-" + uuid.uuid4().hex.encode()
# The example's scenes without any header section: an episode that only reuses the Story Bible.
EPISODE = "MUSEFLOW 2\n\n" + V2_EXAMPLE[V2_EXAMPLE.index("CẢNH 1"):]
NEW_CHARACTER = """[CHAR]
DAIKI: Daiki
  Ngoại hình: 60-year-old manor owner, neatly combed silver hair
  Trang phục: black suit, dark red tie
"""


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


async def _rows(session_factory, model, project_id: str):
    async with session_factory() as session:
        return list((await session.execute(select(model).where(model.project_id == project_id))).scalars().all())


async def _season_one(client: AsyncClient, session_factory) -> tuple[str, str]:
    """Episode 1: the v2 example applied, with an uploaded reference image on Conan."""
    project_id = (await client.post("/api/v1/projects", json={"name": "Conan", "fps": 24})).json()["id"]
    applied = await client.post(
        f"/api/v1/projects/{project_id}/scripts/import",
        json={"raw_content": V2_EXAMPLE, "auto_apply_proposal": True},
    )
    assert applied.status_code == 201, applied.text
    upload = await client.post(
        "/api/v1/assets/upload",
        data={"project_id": project_id, "asset_type": "reference", "is_locked_reference": "true"},
        files={"file": ("conan.png", PNG, "image/png")},
    )
    assert upload.status_code == 201, upload.text
    async with session_factory() as session:
        conan = (await session.execute(select(StoryBibleEntry).where(
            StoryBibleEntry.project_id == project_id, StoryBibleEntry.code_name == "char_conan_edogawa"))).scalar_one()
        conan.reference_asset_ids = [upload.json()["id"]]
        await session.commit()
    return project_id, upload.json()["id"]


async def test_a_new_episode_keeps_the_story_bible_and_its_reference_images(harness) -> None:
    client, session_factory = harness
    season, reference = await _season_one(client, session_factory)

    response = await client.post(
        f"/api/v1/projects/{season}/duplicate", json={"story_bible_only": True, "name": "Conan – Tập 2"}
    )
    assert response.status_code == 201, response.text
    episode = response.json()
    assert episode["name"] == "Conan – Tập 2"
    copied = episode["copied"]
    assert (copied["scenes"], copied["shots"], copied["script_revisions"]) == (0, 0, 0)
    assert copied["story_bible_entries"] == len(await _rows(session_factory, StoryBibleEntry, season))
    assert copied["reference_assets"] == 1

    episode_id = episode["id"]
    assert await _rows(session_factory, ShotRecord, episode_id) == []
    assert await _rows(session_factory, ScriptRevision, episode_id) == []
    entries = {e.code_name: e for e in await _rows(session_factory, StoryBibleEntry, episode_id)}
    [copied_ref] = entries["char_conan_edogawa"].reference_asset_ids
    assert copied_ref != reference
    assets = await _rows(session_factory, Asset, episode_id)
    assert [a.id for a in assets] == [copied_ref]


async def test_an_episode_script_reuses_the_codes_and_keeps_the_bible(harness) -> None:
    client, session_factory = harness
    season, _reference = await _season_one(client, session_factory)
    episode_id = (await client.post(
        f"/api/v1/projects/{season}/duplicate", json={"story_bible_only": True})).json()["id"]
    before = {e.code_name: e for e in await _rows(session_factory, StoryBibleEntry, episode_id)}

    # Without keep_story_bible the codes are unknown to the script.
    refused = await client.post(
        f"/api/v1/projects/{episode_id}/scripts/import",
        json={"raw_content": EPISODE, "auto_apply_proposal": True},
    )
    assert refused.status_code == 422 and "V2_UNKNOWN_CODE" in refused.text

    # A new character defined by the episode is added; the series entries stay as they were.
    script = EPISODE.replace("MUSEFLOW 2\n\n", "MUSEFLOW 2\n\n" + NEW_CHARACTER + "\n", 1)
    applied = await client.post(
        f"/api/v1/projects/{episode_id}/scripts/import",
        json={"raw_content": script, "auto_apply_proposal": True, "keep_story_bible": True},
    )
    assert applied.status_code == 201, applied.text
    assert applied.json()["generated_shots"] == len(analyze_v2(V2_EXAMPLE).shots)

    after = {e.code_name: e for e in await _rows(session_factory, StoryBibleEntry, episode_id)}
    assert set(after) == set(before) | {"char_daiki"}
    for code, entry in before.items():
        assert (after[code].id, after[code].immutable_traits, after[code].reference_asset_ids) == (
            entry.id, entry.immutable_traits, entry.reference_asset_ids)
    shots = await _rows(session_factory, ShotRecord, episode_id)
    assert shots and all(s.prompt_final for s in shots)

    # Re-applying the episode replaces the shots and still keeps the Story Bible.
    again = await client.post(
        f"/api/v1/projects/{episode_id}/scripts/import",
        json={"raw_content": script, "auto_apply_proposal": True, "keep_story_bible": True,
              "replace_existing": True},
    )
    assert again.status_code == 201, again.text
    assert {e.code_name for e in await _rows(session_factory, StoryBibleEntry, episode_id)} == set(after)


def test_inherited_codes_satisfy_the_parser_and_a_redefinition_wins() -> None:
    season = analyze_v2(V2_EXAMPLE)
    rows = [
        type("Row", (), {"entry_type": e_type, **row})
        for e_type, items in (("character", season.characters), ("location", season.locations),
                              ("prop", season.props), ("style", [season.style]))
        for row in items
    ]
    inherited = InheritedBible.from_entries(rows)
    assert "CONAN_EDOGAWA" in inherited.characters and inherited.has_style and inherited.narrator_voice

    episode = analyze_v2(EPISODE, ("16:9", 24), inherited)
    assert episode.errors == []
    assert (episode.characters, episode.locations, episode.props, episode.style) == ([], [], [], None)
    assert [s["subject_codes"] for s in episode.shots] == [s["subject_codes"] for s in season.shots]

    redefined = EPISODE.replace("MUSEFLOW 2\n\n", "MUSEFLOW 2\n\n" + NEW_CHARACTER.replace("DAIKI: Daiki", "CONAN_EDOGAWA: Conan"), 1)
    result = analyze_v2(redefined, ("16:9", 24), inherited)
    assert result.errors == [] and [c["code_name"] for c in result.characters] == ["char_conan_edogawa"]

    assert any(i.code == "V2_UNKNOWN_CODE" for i in analyze_v2(EPISODE, ("16:9", 24)).errors)


def test_the_normalizer_is_told_which_codes_an_episode_reuses() -> None:
    inherited = InheritedBible({"KENJI_YAMADA": ("Kenji Yamada", True)}, frozenset({"LIBRARY"}), frozenset(), True)
    note = series_note(inherited)
    assert "KENJI_YAMADA (Kenji Yamada)" in note and "SET: LIBRARY" in note and "omit [STYLE]" in note
    assert series_note(None) == "" and series_note(InheritedBible()) == ""
