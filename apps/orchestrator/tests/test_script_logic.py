"""Chat-model review of a script's story logic before generation (services/script_logic.py)."""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from muse_orchestrator.application.script_logic_service import ScriptLogicService
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.services import script_logic
from tests.test_reference_images import FakeChat, _setup, _shots, env  # noqa: F401 - pytest fixture


def _shot(id_: str, scene: str, index: int, **kw) -> SimpleNamespace:
    base = dict(id=id_, scene_id=scene, sequence_index=index, title=f"T{index}", subject_codes=["AKIRA"],
                prop_codes=[], shot_size="wide", camera_angle="eye_level", camera_motion="static", composition="",
                action_start="", first_frame_prompt="", action="", action_end="", screen_direction="",
                continuity_state="", continuity_notes="", lighting="", dialogue_lines=[], dialogue="",
                audio_notes="", duration_seconds=5, continuity_mode="standard", previous_shot_id=None)
    return SimpleNamespace(**{**base, **kw})


SCENES = [SimpleNamespace(id="sc2", scene_index=2, title="Gác ga", location_code="PLATFORM", time_of_day="night",
                          lighting_mood="rain", summary=""),
          SimpleNamespace(id="sc1", scene_index=1, title="Vé", location_code="PLATFORM", time_of_day="night",
                          lighting_mood="rain", summary="Akira finds a ticket")]
SHOTS = [
    _shot("s3", "sc2", 3, action="0–2s the door opens and Hana steps out",
          dialogue_lines=[{"at": 3, "speaker": "HANA", "text": "Chuyến cuối đi rồi"}]),
    _shot("s1", "sc1", 1, action="0–3s Akira walks to the bench"),
    _shot("s2", "sc1", 2, action="he reaches under the bench", continuity_mode="frame_chain", previous_shot_id="s1",
          prop_codes=["TICKET"]),
]
ENTRIES = [
    SimpleNamespace(entry_type="location", code_name="PLATFORM", display_name="Platform",
                    immutable_traits="open platform under a roof", mutable_attributes={"lighting_rule": "wet reflections"}),
    SimpleNamespace(entry_type="prop", code_name="TICKET", display_name="Ticket", immutable_traits='"21:47"',
                    mutable_attributes={}),
]


def test_the_digest_numbers_shots_in_film_order_and_names_chained_shots() -> None:
    definitions, blocks = script_logic.script_digest(SCENES, SHOTS, ENTRIES)
    assert definitions == ["SET PLATFORM (Platform): open platform under a roof | lighting_rule: wet reflections",
                           'PROP TICKET (Ticket): "21:47"']
    assert blocks[0].startswith("SCENE 1: Vé | set PLATFORM | night, rain\n  Summary: Akira finds a ticket\nSHOT #1")
    assert 'SHOT #2 "T2" (scene 1, 5 s, continues #1 without a cut)' in blocks[1]
    assert blocks[2].startswith("SCENE 2: Gác ga") and "(scene 2, 5 s, cut)" in blocks[2]
    assert 'Dialogue: 3s HANA: "Chuyến cuối đi rồi"' in blocks[2]
    # The hash follows the script.
    assert script_logic.script_hash(definitions, blocks) != script_logic.script_hash(definitions, blocks[:2])


def test_chunks_carry_the_shot_before_as_context() -> None:
    blocks = [f"b{i}" for i in range(1, 15)]
    parts = script_logic.chunks(blocks, size=12)
    assert [len(c) for c, _ in parts] == [12, 2] and parts[0][1] == "" and parts[1][1] == "b12"
    prompt = script_logic.review_prompt(["SET X"], ["b13"], "b12", "Vietnamese")
    assert "Write problem and fix in Vietnamese." in prompt and "THE SHOT BEFORE" in prompt


def test_the_reply_is_checked_against_the_reviewed_shots() -> None:
    reply = "Sure: " + json.dumps({"issues": [
        {"shot": 2, "category": "prop", "severity": "blocker", "problem": "ticket appears from nowhere", "fix": "plant it"},
        {"shot": "#3", "category": "weird", "severity": "loud", "problem": "x", "fix": ""},
        {"shot": 9, "category": "prop", "severity": "info", "problem": "other chunk", "fix": ""},
        {"shot": 2, "category": "prop", "severity": "info", "problem": "", "fix": ""},
    ]})
    issues = script_logic.parse_review(reply, {2: "s2", 3: "s3"})
    assert issues == [
        {"shot_number": 2, "shot_id": "s2", "category": "prop", "severity": "blocker",
         "problem": "ticket appears from nowhere", "fix": "plant it"},
        {"shot_number": 3, "shot_id": "s3", "category": "other", "severity": "warning", "problem": "x", "fix": ""},
    ]
    with pytest.raises(ValueError):
        script_logic.parse_review("no json", {2: "s2"})


async def test_a_review_runs_on_the_worker_and_goes_stale_when_the_script_changes(env) -> None:  # noqa: F811
    client, maker, pool = env
    pid, cid = await _setup(client)
    url = f"/api/v1/projects/{pid}/logic-review"
    assert (await client.get(url)).json()["state"] == "none"
    staged = await client.post(url, json={"connection_id": cid})
    assert staged.status_code == 202 and staged.json()["state"] == "queued"
    assert pool.jobs[-1][0] == "logic_review_job" and pool.jobs[-1][1] == (pid,)
    assert (await client.post(url, json={"connection_id": cid})).status_code == 409

    shots = await _shots(client, pid)
    reply = json.dumps({"issues": [{"shot": 1, "category": "entrance", "severity": "warning",
                                    "problem": "Không rõ nhân vật đi vào từ đâu", "fix": "Khung đầu: ..."}]})
    chat = FakeChat([reply] * 10)
    async with maker() as session:
        assert await ScriptLogicService(StudioRepository(session), provider_factory=lambda _c: chat).run_staged(pid) == "done"
    prompt = chat.calls[0][0]["content"]
    assert "SHOTS TO REVIEW" in prompt and "SHOT #1" in prompt

    done = (await client.get(url)).json()
    assert (done["state"], done["current"], done["shots"]) == ("done", True, len(shots))
    first = sorted(shots, key=lambda s: s["sequence_index"])[0]
    assert done["issues"][0]["shot_number"] == 1 and done["issues"][0]["category"] == "entrance"
    assert done["issues"][0]["shot_id"] in {s["id"] for s in shots}

    edited = await client.patch(f"/api/v1/projects/{pid}/shots/{first['id']}", json={"camera_motion": "pan left slow"})
    assert edited.status_code == 200
    assert (await client.get(url)).json()["current"] is False


async def test_a_review_the_queue_cannot_take_fails_at_once(env) -> None:  # noqa: F811
    client, _maker, pool = env
    pid, cid = await _setup(client)

    async def refuse(*_args, **_kwargs):
        raise ConnectionError("redis down")

    pool.enqueue_job = refuse
    response = await client.post(f"/api/v1/projects/{pid}/logic-review", json={"connection_id": cid})
    assert response.status_code == 202 and response.json()["state"] == "failed"


def test_a_reply_with_unescaped_quotes_is_still_read() -> None:
    # The first live run: script text quoted inside "fix" broke the JSON twice.
    reply = ('{"issues": [{"shot": 4, "category": "set", "severity": "blocker", "problem": "no door in the set", '
             '"fix": "Add to the SET: "staff door at the far RIGHT""}, {"shot": 6, "category": "time", '
             '"severity": "warning", "problem": "clock reads "21:47"", "fix": "use "21:44""}]}')
    issues = script_logic.parse_review(reply, {4: "s4", 6: "s6"})
    assert [(i["shot_id"], i["category"]) for i in issues] == [("s4", "set"), ("s6", "time")]
    assert issues[0]["fix"] == 'Add to the SET: "staff door at the far RIGHT"'


def test_presence_and_editing_faults_are_kept() -> None:
    # 2026-12-18: the review of "Tiệm sách cũ" named the counter left empty and a jump in time.
    from muse_orchestrator.services.script_logic import REVIEW_INSTRUCTIONS, parse_review

    assert "- presence:" in REVIEW_INSTRUCTIONS and "- editing:" in REVIEW_INSTRUCTIONS
    reply = ('{"issues": [{"shot": 2, "category": "presence", "severity": "blocker", "problem": "p", "fix": "f"},'
             ' {"shot": 4, "category": "editing", "severity": "warning", "problem": "q", "fix": "g"}]}')
    issues = parse_review(reply, {2: "sht_b", 4: "sht_d"})
    assert [i["category"] for i in issues] == ["presence", "editing"]
