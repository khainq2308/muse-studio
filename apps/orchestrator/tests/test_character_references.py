"""Typed reference images of Character DNA version 2 (docs/CHARACTER_DNA_SPEC.md 6.2, 6.7, 7, 14.3; step 1C)."""
from __future__ import annotations

import copy

import pytest

from muse_orchestrator.services import character_dna as dna
from muse_orchestrator.services import character_references as refs
from tests.test_character_dna import _spec_example
from tests.test_reference_images import _bible_reference, _setup, env  # noqa: F401 - pytest fixture

NOW = "2026-10-31T00:00:00Z"
SHA = {"ast_canon": "a" * 64, "ast_face": "b" * 64, "ast_turn": "c" * 64, "ast_uni": "d" * 64,
       "ast_watch": "e" * 64, "ast_canon2": "f" * 64, "ast_extra": "0" * 64}
sha_of = SHA.get


def _profile(**extra_outfit) -> dna.CharacterDnaV2:
    data = copy.deepcopy(_spec_example())
    if extra_outfit:
        data["outfits"].append({"id": "uniform", "name": "school uniform", "upper": "white shirt", "version": 1})
        data["provenance"]["outfits.uniform.name"] = {"status": "proposed", "source_id": "src_ai_research_2026_10_30"}
        data["provenance"]["outfits.uniform.upper"] = {"status": "proposed", "source_id": "src_ai_research_2026_10_30"}
    profile = dna.CharacterDnaV2.model_validate(data)
    return dna.approve(profile, [p for p, r in profile.provenance.items() if r.status == "proposed"], now=NOW)


def _typed(profile: dna.CharacterDnaV2 | None = None) -> dna.CharacterDnaV2:
    """Canonical, face sheet, active turnaround and watch prop sheet, all classified from legacy."""
    p = refs.import_legacy(profile or _profile(), ["ast_canon", "ast_face", "ast_turn", "ast_watch"], now=NOW)
    p = refs.classify(p, "ast_canon", "canonical", sha_of=sha_of, now=NOW)
    p = refs.classify(p, "ast_face", "face_sheet", sha_of=sha_of, now=NOW, panels=["front", "left_profile"])
    p = refs.classify(p, "ast_turn", "turnaround", sha_of=sha_of, now=NOW, outfit_id="episode")
    return refs.classify(p, "ast_watch", "prop_sheet", sha_of=sha_of, now=NOW, prop_id="watch")


def _status(profile: dna.CharacterDnaV2) -> dict[str, str]:
    return {r.asset_id: r.status for r in profile.references}


# --- migration and derived list (13.2 Migration, Derived list) --------------------------------------

def test_import_keeps_order_and_stays_in_legacy_mode_until_every_item_is_classified() -> None:
    p = refs.import_legacy(_profile(), ["ast_turn", "ast_canon"], now=NOW)
    assert [(r.asset_id, r.kind, r.status) for r in p.references] == [
        ("ast_turn", "legacy", "approved"), ("ast_canon", "legacy", "approved")]
    assert refs.reference_mode(p) == "legacy"
    p = refs.classify(p, "ast_canon", "canonical", sha_of=sha_of, now=NOW)
    assert refs.reference_mode(p) == "legacy"  # ast_turn is still unclassified
    p = refs.classify(p, "ast_turn", "turnaround", sha_of=sha_of, now=NOW, outfit_id="episode")
    assert refs.reference_mode(p) == "typed"
    with pytest.raises(dna.DnaEditError, match="already imported"):
        refs.import_legacy(p, ["ast_extra"], now=NOW)


def test_legacy_mode_never_empties_the_reference_list() -> None:
    p = refs.import_legacy(_profile(), ["ast_canon"], now=NOW)
    p = refs.reject_reference(p, "ast_canon", sha_of=sha_of)
    assert refs.reference_mode(p) == "legacy"  # nothing approved: the entry keeps its own list


def test_the_derived_list_has_approved_references_only_in_a_fixed_order() -> None:
    p = _typed(_profile(uniform=True))
    p = refs.add_candidate(p, "ast_uni", "turnaround", now=NOW, outfit_id="uniform")
    p = refs.add_candidate(p, "ast_extra", "group", now=NOW, members=["char_conan_edogawa", "char_ran_mori"])
    assert refs.derived_reference_ids(p) == ["ast_turn", "ast_face", "ast_canon", "ast_watch"]
    p = refs.approve_reference(p, "ast_uni", sha_of=sha_of, now=NOW)
    assert refs.derived_reference_ids(p) == ["ast_turn", "ast_face", "ast_canon", "ast_uni", "ast_watch"]


def test_one_approved_reference_per_slot_and_a_replacement_rejects_the_old_one() -> None:
    p = refs.add_candidate(_typed(), "ast_extra", "face_sheet", now=NOW)
    p = refs.approve_reference(p, "ast_extra", sha_of=sha_of, now=NOW)
    assert _status(p)["ast_face"] == "rejected" and _status(p)["ast_extra"] == "approved"
    with pytest.raises(ValueError, match="two approved"):
        data = p.model_dump(mode="json")
        next(r for r in data["references"] if r["asset_id"] == "ast_face")["status"] = "approved"
        dna.CharacterDnaV2.model_validate(data)


def test_kind_fields_are_required() -> None:
    p = refs.import_legacy(_profile(), ["ast_turn", "ast_watch"], now=NOW)
    with pytest.raises(dna.DnaEditError, match="names no outfit"):
        refs.classify(p, "ast_turn", "turnaround", sha_of=sha_of, now=NOW)
    with pytest.raises(dna.DnaEditError, match="unknown outfit"):
        refs.classify(p, "ast_turn", "turnaround", sha_of=sha_of, now=NOW, outfit_id="pajamas")
    with pytest.raises(dna.DnaEditError, match="unknown signature prop"):
        refs.classify(p, "ast_watch", "prop_sheet", sha_of=sha_of, now=NOW, prop_id="bowtie")
    with pytest.raises(dna.DnaEditError, match="classify it instead"):
        refs.approve_reference(refs.add_candidate(p, "ast_extra", "legacy", now=NOW), "ast_extra", sha_of=sha_of, now=NOW)


# --- fingerprints (13.2 Fingerprints, 13.3 "face sheet regenerated") -------------------------------

def _edit(p: dna.CharacterDnaV2, path: str, value) -> dna.CharacterDnaV2:
    return refs.refresh(dna.apply_changes(p, [{"path": path, "value": value}], source=None, now=NOW), sha_of)


def test_personality_voice_and_proposals_outdate_nothing() -> None:
    p = _typed()
    for path, value in (("personality.temperament", "playful"), ("voice", "young boy, clear")):
        p = _edit(p, path, value)
    proposed = dna.apply_changes(p, [{"path": "hair.color", "value": "dark brown"}],
                                 source={"type": "wiki", "url": "https://x", "captured_at": "2026-10-31"}, now=NOW)
    assert set(_status(refs.refresh(proposed, sha_of)).values()) == {"approved"}


def test_a_hair_change_outdates_the_face_sheet_and_turnarounds_not_the_prop_sheet() -> None:
    p = _edit(_typed(), "hair.color", "very dark brown")
    assert _status(p) == {"ast_canon": "approved", "ast_face": "needs_revalidation",
                          "ast_turn": "needs_revalidation", "ast_watch": "approved"}
    assert refs.derived_reference_ids(p) == ["ast_canon", "ast_watch"]
    assert "no reference needing revalidation" in dna.readiness(p)
    p = refs.approve_reference(p, "ast_face", sha_of=sha_of, now=NOW)  # re-approved after its check
    assert _status(p)["ast_face"] == "approved"


def test_one_outfit_change_outdates_only_its_turnaround() -> None:
    p = _typed(_profile(uniform=True))
    p = refs.approve_reference(refs.add_candidate(p, "ast_uni", "turnaround", now=NOW, outfit_id="uniform"),
                               "ast_uni", sha_of=sha_of, now=NOW)
    p = _edit(p, "outfits.uniform.upper", "white shirt with a blue tie")
    assert _status(p)["ast_uni"] == "needs_revalidation"
    assert _status(p)["ast_turn"] == "approved" and _status(p)["ast_face"] == "approved"


def test_replacing_the_canonical_image_outdates_every_sheet() -> None:
    p = refs.add_candidate(_typed(), "ast_canon2", "canonical", now=NOW)
    p = refs.approve_reference(p, "ast_canon2", sha_of=sha_of, now=NOW)
    assert p.versions.canonical_revision == 1
    assert _status(p) == {"ast_canon": "rejected", "ast_face": "needs_revalidation", "ast_turn": "needs_revalidation",
                          "ast_watch": "approved", "ast_canon2": "approved"}


def test_a_regenerated_face_sheet_outdates_nothing_else() -> None:
    p = refs.add_candidate(_typed(), "ast_extra", "face_sheet", now=NOW, panels=["front"])
    p = refs.approve_reference(p, "ast_extra", sha_of=sha_of, now=NOW)
    assert {a: s for a, s in _status(p).items() if a != "ast_face"} == {
        "ast_canon": "approved", "ast_turn": "approved", "ast_watch": "approved", "ast_extra": "approved"}


def test_readiness_lists_the_missing_sheets() -> None:
    missing = dna.readiness(refs.import_legacy(_profile(), ["ast_canon"], now=NOW))
    assert {"an approved canonical image", "an approved face sheet"} <= set(missing)
    assert not {m for m in dna.readiness(_typed()) if "approved" in m and "canonical" in m}


# --- asset ids inside a profile (14.3 step 3) -------------------------------------------------------

def test_profile_asset_ids_are_listed_and_remapped() -> None:
    attrs = {"dna": _typed().model_dump(mode="json"), "voice": "x"}
    attrs["dna"]["sources"]["src_canon"] = {"type": "canonical", "asset_id": "ast_canon", "captured_at": "2026-10-31"}
    assert refs.profile_asset_ids(attrs) == ["ast_canon", "ast_face", "ast_turn", "ast_watch"]
    mapped = refs.remap_profile_assets(attrs, {"ast_canon": "new_c", "ast_face": "new_f", "ast_turn": "new_t"})
    assert [r["asset_id"] for r in mapped["dna"]["references"]] == ["new_c", "new_f", "new_t"]
    assert mapped["dna"]["sources"]["src_canon"]["asset_id"] == "new_c"
    assert attrs["dna"]["references"][0]["asset_id"] == "ast_canon"  # the original is untouched
    assert refs.remap_profile_assets({"voice": "x"}, {}) == {"voice": "x"}


def test_a_deleted_canonical_outdates_the_sheets() -> None:
    p = refs.remove_asset(_typed(), "ast_canon", sha_of=sha_of)
    assert "ast_canon" not in _status(p) and _status(p)["ast_face"] == "needs_revalidation"


# --- through the API --------------------------------------------------------------------------------

async def test_classifying_references_switches_the_entry_to_a_derived_list(env) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    code = "char_conan_edogawa"
    first = await _bible_reference(client, maker, pid, cid, code)
    second = await _bible_reference(client, maker, pid, cid, code)
    base = f"/api/v1/projects/{pid}/story-bible/{code}/dna"
    assert (await client.post(f"{base}/upgrade", json={"dry_run": False})).status_code == 200

    async def entry() -> dict:
        return next(e for e in (await client.get(f"/api/v1/projects/{pid}/story-bible")).json() if e["code_name"] == code)

    imported = (await client.post(f"{base}/references/import-legacy")).json()
    assert imported["reference_mode"] == "legacy"
    assert [r["kind"] for r in imported["profile"]["references"]] == ["legacy", "legacy"]
    canon = (await client.post(f"{base}/references/{first}/classify", json={"kind": "canonical"})).json()
    assert canon["reference_mode"] == "legacy" and (await entry())["reference_asset_ids"] == [first, second]
    turn = (await client.post(f"{base}/references/{second}/classify",
                              json={"kind": "turnaround", "outfit_id": "episode"})).json()
    assert turn["reference_mode"] == "typed"
    assert (await entry())["reference_asset_ids"] == [second, first]  # active turnaround, then canonical

    # A new image of a migrating entry waits as an unclassified candidate; the list is not touched.
    third = await _bible_reference(client, maker, pid, cid, code)
    profile = (await client.get(base)).json()["profile"]
    assert {"asset_id": third, "kind": "legacy", "status": "candidate"}.items() <= next(
        r for r in profile["references"] if r["asset_id"] == third).items()
    assert (await entry())["reference_asset_ids"] == [second, first]
    assert (await client.post(f"{base}/references/{third}/approve")).status_code == 422
    face = await client.post(f"{base}/references/{third}/classify", json={"kind": "face_sheet", "panels": ["front"]})
    assert face.status_code == 200 and (await entry())["reference_asset_ids"] == [second, third, first]

    # The Story Bible upsert cannot rewrite the derived list.
    current = await entry()
    upsert = await client.post(f"/api/v1/projects/{pid}/story-bible", json={
        "entry_type": "character", "code_name": code, "display_name": current["display_name"],
        "immutable_traits": current["immutable_traits"], "mutable_attributes": current["mutable_attributes"],
        "reference_asset_ids": [first],
    })
    assert upsert.status_code == 409 and "dna_v2_protected" in upsert.text

    # An approved hair change outdates the face sheet and the turnaround: they leave the list.
    edited = await client.post(f"{base}/fields", json={"changes": [{"path": "hair.style", "value": "spiky, short"}]})
    assert edited.status_code == 200, edited.text
    statuses = {r["asset_id"]: r["status"] for r in edited.json()["profile"]["references"]}
    assert statuses == {first: "approved", second: "needs_revalidation", third: "needs_revalidation"}
    assert (await entry())["reference_asset_ids"] == [first]

    # The duplicate's profile names the copied images.
    copy_id = (await client.post(f"/api/v1/projects/{pid}/duplicate", json={"include_content": True})).json()["id"]
    copied = next(e for e in (await client.get(f"/api/v1/projects/{copy_id}/story-bible")).json() if e["code_name"] == code)
    copied_refs = [r["asset_id"] for r in copied["mutable_attributes"]["dna"]["references"]]
    assert len(copied_refs) == 3 and not set(copied_refs) & {first, second, third}
    assert copied["reference_asset_ids"] == [copied_refs[0]]



def test_the_identity_image_follows_the_mode_the_size_and_the_view() -> None:
    from types import SimpleNamespace

    from muse_orchestrator.services.shot_context import _identity
    from muse_orchestrator.services.shot_state import CameraView

    typed = SimpleNamespace(mutable_attributes={"dna": _typed().model_dump(mode="json")}, reference_asset_ids=[])
    seen = SimpleNamespace(outfit_id="episode", camera_view=CameraView(angle="front"))
    unknown = SimpleNamespace(outfit_id="episode", camera_view=CameraView())
    assert _identity(typed, seen, ["face", "hair_front"], "close_up") == ("ast_face", "face_sheet")
    assert _identity(typed, unknown, ["face"], "close_up") == ("ast_turn", "turnaround")   # view unknown
    assert _identity(typed, seen, ["full_body"], "wide") == ("ast_turn", "turnaround")
    legacy = SimpleNamespace(mutable_attributes={}, reference_asset_ids=["v1_first", "v1_second"])
    assert _identity(legacy, seen, ["face"], "close_up") == ("v1_first", "legacy")
    # Only a face sheet approved (no turnaround, no canonical): it is the last resort, never nothing.
    only_face = refs.classify(refs.import_legacy(_profile(), ["ast_face"], now=NOW), "ast_face", "face_sheet",
                              sha_of=sha_of, now=NOW)
    assert refs.reference_mode(only_face) == "typed"
    entry = SimpleNamespace(mutable_attributes={"dna": only_face.model_dump(mode="json")}, reference_asset_ids=[])
    assert _identity(entry, seen, ["full_body"], "wide") == ("ast_face", "face_sheet")



def test_a_rejected_reference_keeps_only_its_status_and_checks_are_bounded() -> None:
    p = refs.add_candidate(_typed(), "ast_extra", "face_sheet", now=NOW)
    p = refs.record_check(p, "ast_extra", description={"hair_color": "dark brown"},
                          disagreements=[{"path": "hair.color", "why": "x" * 500}] * 30, model_id="m", now=NOW)
    item = next(r for r in p.references if r.asset_id == "ast_extra")
    assert len(item.check["disagreements"]) == 12 and len(item.check["disagreements"][0]["why"]) == 160
    p = refs.reject_reference(p, "ast_extra", sha_of=sha_of)
    item = next(r for r in p.references if r.asset_id == "ast_extra")
    assert (item.status, item.description, item.check) == ("rejected", None, None)
