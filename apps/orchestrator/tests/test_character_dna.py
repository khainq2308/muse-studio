"""Character DNA version 2 (docs/CHARACTER_DNA_SPEC.md, step 1A).

The profile is validated strictly, every content field carries provenance, fingerprints use approved
values only, and a version-2 profile changes no prompt in step 1A.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("MEDIA_ROOT", tempfile.mkdtemp(prefix="muse_dna_test_"))

from muse_orchestrator.core.database import get_db  # noqa: E402
from muse_orchestrator.main import app  # noqa: E402
from muse_orchestrator.models.domain import Base, ShotRecord, StoryBibleEntry  # noqa: E402
from muse_orchestrator.services import character_dna as dna  # noqa: E402
from muse_orchestrator.services.script_v2 import V2_EXAMPLE  # noqa: E402

SPEC = Path(__file__).resolve().parents[3] / "docs" / "CHARACTER_DNA_SPEC.md"
NOW = "2026-10-30T12:00:00+00:00"
OPERATOR_PROMPT = {"type": "operator", "channel": "prompt", "quote": "spiky black hair", "captured_at": "2026-10-30"}
WIKI = {"type": "wiki", "url": "https://www.detectiveconanworld.com/wiki/Conan_Edogawa", "captured_at": "2026-10-30"}


def _spec_example() -> dict:
    block = re.findall(r"```jsonc\n(.*?)```", SPEC.read_text(encoding="utf-8"), re.S)[0]
    return json.loads(re.sub(r"\s//[^\n]*", "", block))


def _minimal(**overrides) -> dict:
    doc = {
        "schema_version": 2,
        "outfits": [{"id": "episode"}],
        "active_outfit_id": "episode",
        "sources": {"src_op": {"type": "operator", "channel": "studio", "captured_at": "2026-10-30"}},
    }
    doc.update(overrides)
    return doc


# --- schema and provenance ----------------------------------------------------------------------

def test_the_spec_example_passes_the_strict_model() -> None:
    profile = dna.CharacterDnaV2.model_validate(_spec_example())
    assert profile.hair.color == "black"
    assert profile.provenance["hair.color"].alternatives[0].value == "dark brown"
    assert dna.provenance_errors(profile) == []


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"hair": {"color": "black"}}, "has a value but no provenance record"),
        ({"provenance": {"hair.color": {"status": "approved", "source_id": "src_op"}}}, "has no value"),
        ({"hair": {"color": "black"}, "provenance": {"hair.color": {"status": "proposed", "source_id": "src_x"}}},
         "unknown source"),
        ({"provenance": {"hair.colour": {"status": "missing"}}}, "unknown field"),
        ({"active_outfit_id": "winter"}, "names no outfit"),
        ({"rules": [{"rule_id": "X"}]}, "at most 0"),
    ],
)
def test_the_strict_model_rejects_unsourced_or_inconsistent_profiles(change: dict, message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        dna.CharacterDnaV2.model_validate(_minimal(**change))


def test_a_source_needs_its_capture_date_but_not_a_statement_date() -> None:
    dna.Source.model_validate({**OPERATOR_PROMPT, "stated_at": None})
    with pytest.raises(ValidationError):
        dna.Source.model_validate({"type": "operator", "channel": "prompt"})
    with pytest.raises(ValidationError, match="needs 'url'"):
        dna.Source.model_validate({"type": "wiki", "captured_at": "2026-10-30"})


# --- edits, precedence, approvals and fingerprints ----------------------------------------------

def test_proposals_change_no_fingerprint_and_approvals_do() -> None:
    profile = dna.CharacterDnaV2.model_validate(_minimal())
    proposed = dna.apply_changes(profile, [{"path": "hair.color", "value": "black"}], source=OPERATOR_PROMPT, now=NOW)
    assert proposed.provenance["hair.color"].status == "proposed"
    assert proposed.fingerprints.visual is None and proposed.versions.visual == 1

    approved = dna.approve(proposed, ["hair.color"], now=NOW)
    assert approved.fingerprints.visual is not None
    assert (approved.versions.profile, approved.versions.visual) == (2, 2)

    # Personality and outfit edits leave the visual fingerprint alone.
    calm = dna.apply_changes(approved, [{"path": "personality.temperament", "value": "calm"}], source=None, now=NOW)
    assert calm.fingerprints.visual == approved.fingerprints.visual and calm.versions.profile == 3
    dressed = dna.apply_changes(calm, [{"path": "outfits.episode.lower", "value": "grey shorts"}], source=None, now=NOW)
    assert dressed.fingerprints.visual == calm.fingerprints.visual
    assert dressed.fingerprints.outfits["episode"] is not None


def test_a_weaker_source_becomes_an_alternative_and_the_operator_overrides() -> None:
    profile = dna.apply_changes(
        dna.CharacterDnaV2.model_validate(_minimal()),
        [{"path": "hair.color", "value": "black"}], source=OPERATOR_PROMPT, now=NOW,
    )
    wiki = dna.apply_changes(profile, [{"path": "hair.color", "value": "dark brown"}], source=WIKI, now=NOW)
    assert wiki.hair.color == "black"
    assert [a.value for a in wiki.provenance["hair.color"].alternatives] == ["dark brown"]

    typed = dna.apply_changes(wiki, [{"path": "hair.color", "value": "jet black"}], source=None, now=NOW)
    record = typed.provenance["hair.color"]
    assert typed.hair.color == "jet black" and record.status == "approved"
    assert "black" in [a.value for a in record.alternatives]


def test_edits_to_unknown_fields_or_conflicts_are_refused() -> None:
    profile = dna.CharacterDnaV2.model_validate(_minimal())
    with pytest.raises(dna.DnaEditError, match="unknown field"):
        dna.apply_changes(profile, [{"path": "hair.colour", "value": "black"}], source=None, now=NOW)
    with pytest.raises(dna.DnaEditError, match="no value to approve"):
        dna.approve(profile, ["hair.color"], now=NOW)


def test_derived_traits_use_approved_values_only() -> None:
    profile = dna.apply_changes(
        dna.CharacterDnaV2.model_validate(_minimal()),
        [{"path": "hair.color", "value": "black"}, {"path": "face.signature", "value": "round child face"}],
        source=OPERATOR_PROMPT, now=NOW,
    )
    assert dna.derived_traits(profile) == ""
    approved = dna.approve(profile, ["hair.color"], now=NOW)
    assert dna.derived_traits(approved) == "hair: black"
    missing = dna.readiness(approved)
    assert "an approved canonical image" in missing and "an approved face sheet" in missing
    assert any(item.startswith("an approved turnaround of the active outfit") for item in missing)


# --- upgrade from version 1 ---------------------------------------------------------------------

def test_the_upgrade_moves_each_v1_field_whole_and_proposes_it() -> None:
    attributes = {
        "dna": {"face": "small round child face", "eyes": "large blue eyes", "hair": "dark brown, cowlick",
                "build": "about 4 heads tall", "apparent_age": "7-year-old boy",
                "expression": "confident smirk", "signature_detail": "round glasses and a red bow tie"},
        "current_outfit": "blue blazer, red bow tie, light blue shorts",
        "voice": "a boy's voice",
    }
    profile = dna.upgrade_from_v1(
        display_name="Conan Edogawa", attributes=attributes,
        immutable_traits="face: small round child face; acting: calm and analytical", now=NOW,
    )
    assert profile.identity.visual_age == 7
    assert profile.face.signature == "small round child face" and profile.face.eyes.shape == "large blue eyes"
    assert profile.outfits[0].details == ["blue blazer, red bow tie, light blue shorts"]
    assert profile.performance.acting == "calm and analytical" and profile.voice == "a boy's voice"
    assert {r.status for r in profile.provenance.values()} == {"proposed"}
    assert profile.sources["src_dna_v1"].type == "ai"
    assert profile.fingerprints.visual is None

    # "late 30s" is not an explicit age: it stays text only.
    kogoro = dna.upgrade_from_v1(display_name="Kogoro", attributes={"dna": {"apparent_age": "late 30s man"}},
                                 immutable_traits="", now=NOW)
    assert kogoro.identity.visual_age is None


# --- API ----------------------------------------------------------------------------------------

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


async def _project(client: AsyncClient) -> str:
    project_id = (await client.post("/api/v1/projects", json={"name": "Conan", "fps": 24})).json()["id"]
    applied = await client.post(
        f"/api/v1/projects/{project_id}/scripts/import", json={"raw_content": V2_EXAMPLE, "auto_apply_proposal": True}
    )
    assert applied.status_code == 201, applied.text
    return project_id


async def _prompts(session_factory, project_id: str) -> dict[str, tuple[str, str, str]]:
    async with session_factory() as session:
        rows = (await session.execute(select(ShotRecord).where(ShotRecord.project_id == project_id))).scalars()
        return {r.id: (r.prompt_final, r.motion_prompt, r.prompt_hash) for r in rows}


async def test_an_upgrade_changes_no_prompt_and_keeps_version_1(harness) -> None:
    client, session_factory = harness
    project_id = await _project(client)
    base = f"/api/v1/projects/{project_id}/story-bible/char_conan_edogawa/dna"
    before = await _prompts(session_factory, project_id)

    assert (await client.get(base)).json()["schema_version"] == 1
    dry = await client.post(f"{base}/upgrade", json={"dry_run": True})
    assert dry.status_code == 200, dry.text
    assert dry.json()["dry_run"] is True and dry.json()["schema_version"] == 2
    assert (await client.get(base)).json()["schema_version"] == 1  # nothing written

    async with session_factory() as session:
        entry = (await session.execute(select(StoryBibleEntry).where(
            StoryBibleEntry.project_id == project_id, StoryBibleEntry.code_name == "char_conan_edogawa"))).scalar_one()
        traits, refs, v1 = entry.immutable_traits, list(entry.reference_asset_ids), entry.mutable_attributes.get("dna")

    done = await client.post(f"{base}/upgrade", json={"dry_run": False})
    assert done.status_code == 200, done.text
    assert done.json()["readiness"], "nothing is approved yet"
    again = await client.post(f"{base}/upgrade", json={"dry_run": False})
    assert again.status_code == 409 and again.json()["category"] == "dna_already_v2"

    async with session_factory() as session:
        entry = (await session.execute(select(StoryBibleEntry).where(
            StoryBibleEntry.project_id == project_id, StoryBibleEntry.code_name == "char_conan_edogawa"))).scalar_one()
        assert entry.immutable_traits == traits and entry.reference_asset_ids == refs
        assert entry.mutable_attributes.get("dna_v1") == v1
        assert entry.mutable_attributes["dna"]["schema_version"] == 2

    # Edits and approvals go through the DNA endpoints; prompts stay byte-identical.
    proposed = await client.post(f"{base}/fields", json={
        "source": {**OPERATOR_PROMPT, "captured_from": "operator character prompt"},
        "changes": [{"path": "hair.color", "value": "black", "quote": "spiky black hair"}],
    })
    assert proposed.status_code == 200, proposed.text
    assert proposed.json()["profile"]["provenance"]["hair.color"]["status"] == "proposed"
    approved = await client.post(f"{base}/approve", json={"paths": ["hair.color"]})
    assert approved.status_code == 200, approved.text
    assert approved.json()["profile"]["fingerprints"]["visual"].startswith("sha256:")
    bad = await client.post(f"{base}/fields", json={"changes": [{"path": "hair.colour", "value": "x"}]})
    assert bad.status_code == 422 and bad.json()["category"] == "dna_invalid"

    # Step 1A: the profile reaches no prompt. Force a recompile of every shot (an unchanged upsert
    # of the entry) and compare: byte-identical prompts and hashes.
    conan = next(e for e in (await client.get(f"/api/v1/projects/{project_id}/story-bible")).json()
                 if e["code_name"] == "char_conan_edogawa")
    echoed = await client.post(f"/api/v1/projects/{project_id}/story-bible", json={
        k: conan[k] for k in ("entry_type", "code_name", "display_name", "immutable_traits",
                              "mutable_attributes", "reference_asset_ids", "requires_reference_lock")})
    assert echoed.status_code == 201 and echoed.json()["status"] == "recompiled_downstream_shots"
    assert await _prompts(session_factory, project_id) == before


async def test_the_story_bible_upsert_cannot_overwrite_a_v2_profile(harness) -> None:
    client, session_factory = harness
    project_id = await _project(client)
    base = f"/api/v1/projects/{project_id}/story-bible/char_conan_edogawa/dna"
    assert (await client.post(f"{base}/upgrade", json={"dry_run": False})).status_code == 200
    bible = {e["code_name"]: e for e in (await client.get(f"/api/v1/projects/{project_id}/story-bible")).json()}
    conan = bible["char_conan_edogawa"]
    body = {k: conan[k] for k in ("entry_type", "code_name", "display_name", "immutable_traits",
                                  "mutable_attributes", "reference_asset_ids", "requires_reference_lock")}

    # Echoing the profile unchanged (an edit of another field) is fine.
    same = await client.post(f"/api/v1/projects/{project_id}/story-bible", json={**body, "display_name": "Conan"})
    assert same.status_code == 201, same.text

    # The version-1 editor writing seven text fields would erase the profile: refused.
    v1 = {**body, "mutable_attributes": {**body["mutable_attributes"], "dna": {"face": "round"}}}
    refused = await client.post(f"/api/v1/projects/{project_id}/story-bible", json=v1)
    assert refused.status_code == 409 and refused.json()["category"] == "dna_v2_protected"

    # A version-2 profile cannot be created through the upsert either.
    ran = bible["char_ran_mori"]
    smuggled = {k: ran[k] for k in body} | {"mutable_attributes": {**ran["mutable_attributes"],
                                                                     "dna": conan["mutable_attributes"]["dna"]}}
    assert (await client.post(f"/api/v1/projects/{project_id}/story-bible", json=smuggled)).status_code == 422


async def test_dna_endpoints_refuse_other_entry_types_and_unknown_codes(harness) -> None:
    client, _ = harness
    project_id = await _project(client)
    bible = (await client.get(f"/api/v1/projects/{project_id}/story-bible")).json()
    location = next(e["code_name"] for e in bible if e["entry_type"] == "location")
    response = await client.post(f"/api/v1/projects/{project_id}/story-bible/{location}/dna/upgrade", json={})
    assert response.status_code == 422 and response.json()["category"] == "not_a_character"
    missing = await client.get(f"/api/v1/projects/{project_id}/story-bible/char_nobody/dna")
    assert missing.status_code == 404


def test_the_dna_service_and_the_story_bible_upsert_share_one_size_ceiling() -> None:
    # The Studio re-saves an entry with its whole mutable_attributes: a profile the DNA service may
    # write must still pass the upsert.
    from muse_orchestrator.api.pipeline import MAX_MUTABLE_ATTRIBUTES_CHARS
    from muse_orchestrator.application.character_dna_service import MAX_ATTRIBUTES_CHARS

    assert MAX_ATTRIBUTES_CHARS == MAX_MUTABLE_ATTRIBUTES_CHARS
