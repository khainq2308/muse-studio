"""Character sheets: prompts and jobs that draw typed references (docs/CHARACTER_DNA_SPEC.md 6.2, 6.5; step 1C)."""
from __future__ import annotations

from muse_orchestrator.application.reference_image_service import CANONICAL_NOTE
from muse_orchestrator.services import character_dna as dna
from muse_orchestrator.services import character_references as refs
from muse_orchestrator.services.sheet_prompts import (
    canonical_candidate_prompt,
    face_sheet_prompt,
    missing_for_sheets,
    prop_sheet_prompt,
    turnaround_prompt,
)
from tests.test_character_dna import _spec_example
from tests.test_character_references import NOW, _profile, sha_of
from tests.test_reference_images import DONE, FakeImageProvider, _bible_reference, _run, _setup, env  # noqa: F401


def test_prompts_use_approved_values_only() -> None:
    proposed = dna.CharacterDnaV2.model_validate(_spec_example())
    assert "black" not in canonical_candidate_prompt(proposed, "Conan")  # nothing approved yet
    approved = _profile()
    text = canonical_candidate_prompt(approved, "Conan")
    assert "Hair: black, short, spiky, spiky fringe." in text and "navy blazer" in text and "exactly 4 heads tall" in text
    assert "large, round blue eyes" in text
    assert "silver wristwatch on the left wrist (the character's own left)" in text
    assert "analytical" not in text  # personality never enters an image prompt


def test_face_sheet_names_each_panel_by_side_and_in_screen_terms() -> None:
    text = face_sheet_prompt(_profile(), "Conan", ["front", "left_profile", "right_three_quarter"])
    assert "1. front view" in text
    assert "2. profile of the character's LEFT side: the face points to the left edge of the image" in text
    assert "3. three-quarter view of the character's RIGHT side: the face points toward the right side" in text
    assert "thinking (eyes narrowed, brows lowered, mouth closed)" in text
    assert "large black-rimmed glasses" in text  # a face prop in every view


def test_a_symmetric_face_row_and_exact_colours() -> None:
    text = face_sheet_prompt(_profile(), "Conan", ["left_three_quarter", "front", "right_three_quarter"])
    assert text.index("1. three-quarter view of the character's LEFT side") < text.index("2. front view") < text.index(
        "3. three-quarter view of the character's RIGHT side")
    assert "the left view faces the left edge of the image" in text
    assert "Exact colours, never lighter, browner or another hue: hair black (pure jet black, not dark brown); eyes blue" in text
    assert "navy blazer; grey shorts" in turnaround_prompt(_profile(), "Conan", "episode")
    assert "pure jet black" in canonical_candidate_prompt(_profile(), "Conan")


def test_turnaround_and_prop_sheet() -> None:
    text = turnaround_prompt(_profile(), "Conan", "episode")
    assert "4. back view" in text and "Outfit: white shirt, red bow tie, navy blazer, grey shorts" in text
    assert "silver wristwatch" in prop_sheet_prompt(_profile(), "Conan", "watch")


def test_sheets_wait_for_the_canonical_image_and_core_fields() -> None:
    p = refs.import_legacy(_profile(), ["ast_canon"], now=NOW)
    assert missing_for_sheets(p, "face_sheet") == ["an approved canonical image"]
    assert missing_for_sheets(p, "canonical") == []
    p = refs.classify(p, "ast_canon", "canonical", sha_of=sha_of, now=NOW)
    assert missing_for_sheets(p, "turnaround") == []
    bare = dna.CharacterDnaV2.model_validate(_spec_example())
    assert "approved hair colour (hair.color)" in missing_for_sheets(bare, "canonical")


async def test_sheet_jobs_draw_candidates_against_the_canonical_image(env) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    code = "char_conan_edogawa"
    first = await _bible_reference(client, maker, pid, cid, code)
    base = f"/api/v1/projects/{pid}/story-bible/{code}/dna"
    sheets = f"/api/v1/projects/{pid}/story-bible/{code}/sheets"
    assert (await client.post(f"{base}/upgrade", json={"dry_run": False})).status_code == 200
    typed = await client.post(f"{base}/fields", json={"changes": [
        {"path": "face.signature", "value": "small round child face"},
        {"path": "hair.color", "value": "black"}, {"path": "hair.style", "value": "spiky"}]})
    assert typed.status_code == 200, typed.text

    not_imported = await client.post(sheets, json={"connection_id": cid, "kind": "canonical"})
    assert not_imported.status_code == 409 and not_imported.json()["category"] == "dna_references_not_imported"
    await client.post(f"{base}/references/import-legacy")
    early = await client.post(sheets, json={"connection_id": cid, "kind": "face_sheet"})
    assert early.status_code == 409 and "canonical image" in early.text

    candidates = (await client.post(sheets, json={"connection_id": cid, "kind": "canonical", "count": 2})).json()
    assert len(candidates) == 2 and candidates[0]["sheet"]["kind"] == "canonical"
    assert candidates[0]["prompt"].startswith("Character design of Conan Edogawa")
    for job in candidates:
        assert await _run(maker, job["id"], FakeImageProvider([DONE])) == "succeeded"
    profile = (await client.get(base)).json()["profile"]
    drawn = [r for r in profile["references"] if r["kind"] == "canonical"]
    assert [r["status"] for r in drawn] == ["candidate", "candidate"]
    chosen = drawn[1]["asset_id"]
    assert (await client.post(f"{base}/references/{chosen}/approve")).status_code == 200

    face = (await client.post(sheets, json={"connection_id": cid, "kind": "face_sheet", "panels": ["front", "left_profile"]})).json()
    (job,) = face
    assert job["reference_asset_ids"] == [chosen] and job["prompt"].startswith(CANONICAL_NOTE)
    assert job["sheet"] == {"kind": "face_sheet", "outfit_id": None, "prop_id": None, "panels": ["front", "left_profile"]}
    assert await _run(maker, job["id"], FakeImageProvider([DONE])) == "succeeded"
    turn = (await client.post(sheets, json={"connection_id": cid, "kind": "turnaround"})).json()[0]
    assert turn["sheet"]["outfit_id"] == "episode"
    assert await _run(maker, turn["id"], FakeImageProvider([DONE])) == "succeeded"

    profile = (await client.get(base)).json()["profile"]
    by_kind = {r["kind"]: r for r in profile["references"] if r["status"] == "candidate"}
    assert by_kind["face_sheet"]["panels"] == ["front", "left_profile"] and by_kind["turnaround"]["outfit_id"] == "episode"
    entry = next(e for e in (await client.get(f"/api/v1/projects/{pid}/story-bible")).json() if e["code_name"] == code)
    assert entry["reference_asset_ids"] == [first]  # legacy mode: the entry's own list is untouched


# --- sheet check (9.5) and the canonical description (6.5) ----------------------------------------

import json  # noqa: E402

from muse_orchestrator.application.reference_image_service import ReferenceImageService  # noqa: E402
from muse_orchestrator.infrastructure.repositories import StudioRepository  # noqa: E402
from muse_orchestrator.services.sheet_check import (  # noqa: E402
    comparison_pairs,
    describe_prompt,
    parse_comparison,
    parse_description,
    proposed_from_description,
)


class FakeChat:
    """Stage A (an image in the message) answers ``descriptions`` in turn; stage B (text only) ``verdict``."""

    def __init__(self, descriptions: list[dict], verdict: dict | None = None) -> None:
        self.descriptions, self.verdict, self.calls = list(descriptions), verdict, []

    async def chat_completion(self, messages, model, timeout=None):
        content = messages[-1]["content"]
        self.calls.append("image" if isinstance(content, list) else "text")
        if isinstance(content, list):
            return json.dumps(self.descriptions.pop(0))
        return json.dumps(self.verdict or {"results": []})


async def _run_with_chat(maker, job_id: str, chat: FakeChat) -> str:
    async with maker() as session:
        service = ReferenceImageService(StudioRepository(session), provider_factory=lambda conn: FakeImageProvider([DONE]),
                                        sleep=lambda _s: _noop(), chat_provider_factory=lambda conn: chat)
        return await service.run_job(job_id)


async def _noop() -> None:
    return None


def test_the_description_prompt_carries_no_expected_value() -> None:
    prompt = describe_prompt()
    assert "black" not in prompt and "grey" not in prompt and "spiky" not in prompt
    assert parse_description('ok {"hair_color": "dark  brown", "other": "x"}') == {"hair_color": "dark brown"}


def test_pairs_compare_approved_values_and_the_canonical_description() -> None:
    profile = _profile()
    seen = {"hair_color": "dark brown", "outfit_outerwear": "royal blue blazer", "eye_color": "not_visible"}
    pairs = comparison_pairs(profile, seen, "episode", canonical={"hair_color": "black"})
    assert [(p["path"], p["expected"], p["against"]) for p in pairs] == [
        ("hair.color", "black", "approved"), ("hair.color", "black", "canonical"),
        ("outfits.episode.outerwear", "navy blazer", "approved")]
    verdict = {"results": [{"n": 1, "match": False, "why": "brown is not black"}, {"n": 3, "match": False}, {"n": 2, "match": True}]}
    found = parse_comparison(json.dumps(verdict), pairs)
    assert [(d["path"], d["against"]) for d in found] == [("hair.color", "approved"), ("outfits.episode.outerwear", "approved")]
    assert proposed_from_description(profile, seen)[0] == {
        "path": "hair.color", "value": "dark brown", "quote": "canonical image, hair_color: dark brown"}


async def test_the_sheet_check_records_unconfirmed_disagreements_the_operator_can_confirm(env) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    code = "char_conan_edogawa"
    await _bible_reference(client, maker, pid, cid, code)
    base = f"/api/v1/projects/{pid}/story-bible/{code}/dna"
    sheets = f"/api/v1/projects/{pid}/story-bible/{code}/sheets"
    await client.post(f"{base}/upgrade", json={"dry_run": False})
    await client.post(f"{base}/fields", json={"changes": [
        {"path": "face.signature", "value": "small round child face"},
        {"path": "hair.color", "value": "black"}, {"path": "hair.style", "value": "spiky"}]})
    await client.post(f"{base}/references/import-legacy")

    # A canonical candidate: described blind; approving it proposes what was seen.
    (candidate,) = (await client.post(sheets, json={"connection_id": cid, "kind": "canonical"})).json()
    chat = FakeChat([{"hair_color": "dark brown", "eye_color": "blue", "outfit_outerwear": "navy blazer"}],
                    {"results": [{"n": 1, "match": False, "why": "dark brown is not black"}]})
    assert await _run_with_chat(maker, candidate["id"], chat) == "succeeded"
    assert chat.calls == ["image", "text"]
    profile = (await client.get(base)).json()["profile"]
    canonical = next(r for r in profile["references"] if r["kind"] == "canonical")
    assert canonical["description"]["hair_color"] == "dark brown"
    assert [(d["path"], d["against"]) for d in canonical["check"]["disagreements"]] == [("hair.color", "approved")]
    approved = (await client.post(f"{base}/references/{canonical['asset_id']}/approve")).json()["profile"]
    # The operator typed "black": it stays, the canonical "dark brown" is an alternative; new values are proposed.
    assert approved["hair"]["color"] == "black" and approved["provenance"]["hair.color"]["status"] == "approved"
    assert approved["provenance"]["hair.color"]["alternatives"][-1]["value"] == "dark brown"
    assert approved["face"]["eyes"]["color"] == "blue" and approved["provenance"]["face.eyes.color"]["status"] == "proposed"

    # A face sheet: compared with the approved values and the canonical description.
    (face,) = (await client.post(sheets, json={"connection_id": cid, "kind": "face_sheet"})).json()
    chat = FakeChat([{"hair_color": "brown"}], {"results": [{"n": 1, "match": False, "why": "brown"}, {"n": 2, "match": True}]})
    assert await _run_with_chat(maker, face["id"], chat) == "succeeded"
    profile = (await client.get(base)).json()["profile"]
    sheet = next(r for r in profile["references"] if r["kind"] == "face_sheet")
    assert [(d["path"], d["against"]) for d in sheet["check"]["disagreements"]] == [("hair.color", "approved")]
    assert sheet["status"] == "candidate"  # advisory: the check never rejects
    refused = await client.post(f"{base}/references/{sheet['asset_id']}/conflicts", json={"path": "hair.style"})
    assert refused.status_code == 422
    confirmed = (await client.post(f"{base}/references/{sheet['asset_id']}/conflicts", json={"path": "hair.color"})).json()
    assert confirmed["profile"]["provenance"]["hair.color"]["status"] == "conflict"
    assert "no field in conflict" in confirmed["readiness"]


async def test_a_failed_check_is_recorded_and_the_sheet_stays(env) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    code = "char_conan_edogawa"
    await _bible_reference(client, maker, pid, cid, code)
    base = f"/api/v1/projects/{pid}/story-bible/{code}/dna"
    await client.post(f"{base}/upgrade", json={"dry_run": False})
    await client.post(f"{base}/fields", json={"changes": [
        {"path": "face.signature", "value": "round face"}, {"path": "hair.color", "value": "black"},
        {"path": "hair.style", "value": "spiky"}]})
    await client.post(f"{base}/references/import-legacy")
    (job,) = (await client.post(f"/api/v1/projects/{pid}/story-bible/{code}/sheets",
                                json={"connection_id": cid, "kind": "canonical"})).json()

    class Broken(FakeChat):
        async def chat_completion(self, messages, model, timeout=None):
            return "I cannot describe this."

    assert await _run_with_chat(maker, job["id"], Broken([])) == "succeeded"
    ref = next(r for r in (await client.get(base)).json()["profile"]["references"] if r["kind"] == "canonical")
    assert ref["status"] == "candidate" and ref["check"]["error"].startswith("check failed")
