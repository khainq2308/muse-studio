"""Shot state and scene entry state through the API (docs/CHARACTER_DNA_SPEC.md step 1B)."""
from __future__ import annotations

from httpx import AsyncClient

from muse_orchestrator.application import pipeline_service
from muse_orchestrator.core.config import settings
from muse_orchestrator.services.character_dna import CharacterDnaV2, approve
from muse_orchestrator.services.reference_prompts import shot_first_frame_prompt
from muse_orchestrator.services.script_v2 import V2_EXAMPLE
from tests.test_character_dna import _spec_example
from tests.test_m2_pipeline import client  # noqa: F401 - pytest fixture

CONAN = "char_conan_edogawa"
_SCENE_2 = V2_EXAMPLE[V2_EXAMPLE.index("CẢNH 1"):].replace("CẢNH 1 (0:00–0:10)", "CẢNH 2 (0:10–0:20)").replace("SHOT 1.", "SHOT 2.")
TWO_SCENES = f"{V2_EXAMPLE.rstrip()}\n\n{_SCENE_2}"


async def _project(client: AsyncClient) -> tuple[str, list[dict]]:  # noqa: F811
    pid = (await client.post("/api/v1/projects", json={"name": "Shot state", "style_preset": "anime"})).json()["id"]
    response = await client.post(f"/api/v1/projects/{pid}/scripts/import",
                                 json={"raw_content": TWO_SCENES, "auto_apply_proposal": True})
    assert response.status_code == 201, response.text
    return pid, (await client.get(f"/api/v1/projects/{pid}/shots")).json()


async def _patch(client: AsyncClient, pid: str, shot_id: str, body: dict):  # noqa: F811
    return await client.patch(f"/api/v1/projects/{pid}/shots/{shot_id}", json=body)


async def test_a_body_view_enters_the_prompt_and_clearing_it_restores_the_hash(client: AsyncClient) -> None:  # noqa: F811
    pid, shots = await _project(client)
    stairs = shots[1]
    state = {"characters": {CONAN: {"camera_view": {"angle": "back"}, "head_turn": "over_shoulder_left"}}}
    response = await _patch(client, pid, stairs["id"], {"shot_state": state})
    assert response.status_code == 200, response.text
    assert "seen from behind, head turned back over the left shoulder (the character's own left)" in response.json()["prompt_final"]
    assert response.json()["prompt_hash"] != stairs["prompt_hash"]
    listed = {s["id"]: s for s in (await client.get(f"/api/v1/projects/{pid}/shots")).json()}
    assert listed[stairs["id"]]["shot_state"]["characters"][CONAN]["head_turn"] == "over_shoulder_left"
    # Conan's view is set now; Kogoro and Ran still have their backs to the camera without one.
    lint = listed[stairs["id"]]["lint_report"]
    assert [i["code"] for i in lint] == ["CHARACTER_VIEW_UNSPECIFIED"] and "Conan" not in lint[0]["message"]

    view = (await client.get(f"/api/v1/projects/{pid}/shots/{stairs['id']}/state")).json()
    conan = next(c for c in view["characters"] if c["code"] == CONAN)
    assert (conan["face_view"], conan["face_side"]) == ("profile", "character_left")
    assert conan["screen_position"] == "screen_right" and conan["sources"]["screen_position"] == "legacy"
    assert conan["sources"]["camera_view"] == "shot_state"
    assert "hair_back" in conan["clip_regions"]

    cleared = await _patch(client, pid, stairs["id"], {"shot_state": {}})
    assert cleared.status_code == 200 and cleared.json()["prompt_hash"] == stairs["prompt_hash"]


async def test_a_shot_state_that_does_not_fit_its_shot_is_rejected(client: AsyncClient) -> None:  # noqa: F811
    pid, shots = await _project(client)
    clock, stairs = shots[0], shots[1]
    bad = await _patch(client, pid, clock["id"], {"shot_state": {"characters": {CONAN: {"head_turn": "forward"}}}})
    assert bad.status_code == 422 and "cast" in bad.text
    no_face = {"characters": {CONAN: {"camera_view": {"angle": "back"}, "head_turn": "forward", "clip_regions": ["face"]}}}
    assert (await _patch(client, pid, stairs["id"], {"shot_state": no_face})).status_code == 422
    assert (await _patch(client, pid, stairs["id"], {"shot_state": {"mood": "tense"}})).status_code == 422
    v1_outfit = {"characters": {CONAN: {"outfit_id": "episode"}}}
    assert (await _patch(client, pid, stairs["id"], {"shot_state": v1_outfit})).status_code == 422
    pov = {"pov": {"character": CONAN}}
    assert (await _patch(client, pid, stairs["id"], {"shot_state": pov})).status_code == 422


async def test_prop_states_reach_the_prompt_and_carry_to_later_shots(client: AsyncClient) -> None:  # noqa: F811
    pid, shots = await _project(client)
    yuka = "char_yuka_kobayashi"
    state = {"props": {"prop_teacup#1": {"state": "in_hand", "holder": yuka,
                                         "placement": {"body_part": "hand", "side": "right"}}}}
    response = await _patch(client, pid, shots[1]["id"], {"shot_state": state})
    assert response.status_code == 200, response.text
    assert "teacup (white porcelain teacup with a thin gold rim): held in Yuka Kobayashi's right hand" in response.json()["prompt_final"]
    # Scene 2 continues by default: the teacup crosses the scene boundary unconfirmed.
    later = (await client.get(f"/api/v1/projects/{pid}/shots/{shots[2]['id']}/state")).json()
    assert later["props_start"]["prop_teacup#1"]["holder"] == yuka
    assert [i["code"] for i in later["issues"]] == ["PROP_STATE_ACROSS_SCENE_UNCONFIRMED"]

    replacement = {"props": {"prop_teacup#2": {"state": "on_surface", "surface": "the table", "replaces": "prop_teacup#1"}}}
    rejected = await _patch(client, pid, shots[3]["id"], {"shot_state": replacement})
    assert rejected.status_code == 422 and "destroyed" in rejected.text


async def test_scene_entry_state_links(client: AsyncClient) -> None:  # noqa: F811
    pid, shots = await _project(client)
    scenes = (await client.get(f"/api/v1/projects/{pid}/scenes")).json()
    assert [(s["link"], s["link_source"]) for s in scenes] == [("story_start", "default"), ("continues_previous", "default")]
    first, second = scenes
    wrong = await client.patch(f"/api/v1/projects/{pid}/scenes/{first['id']}", json={"entry_state": {"link": "new_sequence"}})
    assert wrong.status_code == 422
    wrong = await client.patch(f"/api/v1/projects/{pid}/scenes/{second['id']}", json={"entry_state": {"link": "story_start"}})
    assert wrong.status_code == 422
    ok = await client.patch(f"/api/v1/projects/{pid}/scenes/{second['id']}", json={"entry_state": {"link": "new_sequence"}})
    assert ok.status_code == 200, ok.text
    assert (ok.json()["link"], ok.json()["link_source"]) == ("new_sequence", "operator")
    reset = await client.patch(f"/api/v1/projects/{pid}/scenes/{second['id']}", json={"entry_state": None})
    assert reset.json()["link_source"] == "default"


def test_first_frame_prompt_adds_views_and_prop_states_only_when_given() -> None:
    class Entry:
        def __init__(self, name: str, traits: str, kind: str = "character") -> None:
            self.display_name, self.immutable_traits, self.entry_type = name, traits, kind
            self.mutable_attributes: dict = {}

    class Shot:
        first_frame_prompt = ""
        shot_size, camera_angle, action_start, action, composition = "close_up", "eye_level", "Conan waits", "", ""
        outfit_overrides: dict = {}
        subject_codes = [CONAN]
        location_code = ""
        prop_codes = ["prop_teacup"]
        emotion = lighting = ""

    entries = {CONAN: Entry("Conan Edogawa", "small boy"), "prop_teacup": Entry("Teacup", "white cup", "prop")}
    before = shot_first_frame_prompt(Shot(), entries, None)
    assert shot_first_frame_prompt(Shot(), entries, None, views={}, prop_states={}) == before
    after = shot_first_frame_prompt(Shot(), entries, None, views={CONAN: "seen from behind"},
                                    prop_states={"prop_teacup": "held in Conan Edogawa's hand"})
    assert "Conan Edogawa: small boy; seen from behind." in after
    assert "Prop, Teacup: white cup; held in Conan Edogawa's hand." in after


async def test_a_ready_profile_drives_the_character_block_and_the_video_locks(client: AsyncClient, monkeypatch) -> None:  # noqa: F811
    profile = CharacterDnaV2.model_validate(_spec_example())
    profile = approve(profile, [p for p, r in profile.provenance.items() if r.status == "proposed"], now="2026-10-30T00:00:00Z")
    # The spec example has no sheets or rules; stand in for readiness to check the wiring.
    monkeypatch.setattr(pipeline_service, "ready_profiles", lambda entries: {CONAN: profile})
    calls: list[list[str]] = []
    real_locks = pipeline_service.identity_locks

    def spy(*args, **kwargs):
        calls.append(locks := real_locks(*args, **kwargs))
        return locks

    monkeypatch.setattr(pipeline_service, "identity_locks", spy)
    pid, shots = await _project(client)
    stairs = shots[1]
    # The DNA block replaces the version-1 text: approved values, no personality.
    assert "Conan Edogawa (" in stairs["prompt_final"] and "navy blazer" in stairs["prompt_final"]
    assert "quietly cocky" not in stairs["prompt_final"]
    assert calls == []  # the video locks are off by default (D7)
    monkeypatch.setattr(settings, "video_identity_locks", True)
    await _patch(client, pid, stairs["id"], {"emotion": "tense"})
    assert any(lock.startswith("Conan Edogawa — identity:") for locks in calls for lock in locks)


def test_video_locks_and_the_continuity_line_enter_the_motion_prompt() -> None:
    from dataclasses import replace

    from muse_orchestrator.services.prompt_compiler import ShotSpec, motion_prompt

    spec = ShotSpec(shot_id="s", scene_id="c", sequence_index=1, subject_ids=[], location_id="l", shot_size="medium",
                    camera_angle="eye_level", camera_motion="static", composition="", action="Conan turns",
                    action_start="", action_end="", continuity_notes="", duration_seconds=4)
    plain = motion_prompt(spec, "", [], False)
    locked = motion_prompt(replace(spec, video_locks=["Conan — identity: black hair"]), "", [], False)
    assert "Characters:" not in plain and "do not mirror the frame" not in plain
    assert "Characters: Conan — identity: black hair." in locked and "do not mirror the frame" in locked


def test_the_action_beats_end_before_the_next_rule() -> None:
    from dataclasses import replace

    from muse_orchestrator.services.prompt_compiler import INTERIOR_WEATHER_RULE, ShotSpec, motion_prompt

    spec = ShotSpec(shot_id="s", scene_id="c", sequence_index=1, subject_ids=[], location_id="l", shot_size="medium",
                    camera_angle="eye_level", camera_motion="static", composition="",
                    action="0–3s Akira walks to the bench; 3–5s he closes his umbrella",
                    action_start="", action_end="", continuity_notes="", duration_seconds=5)
    prompt = motion_prompt(spec, "", [], True)
    assert "closes his umbrella. Objects stay as in the first frame" in prompt and INTERIOR_WEATHER_RULE in prompt
    # A beat that already ends a sentence gets no second full stop.
    done = motion_prompt(replace(spec, action="Akira sits down."), "", [], False)
    assert "Akira sits down. " in done and "down.." not in done


async def test_clearing_a_destroyed_state_that_a_replacement_needs_is_refused(client: AsyncClient) -> None:  # noqa: F811
    pid, shots = await _project(client)
    destroyed = {"props": {"prop_teacup#1": {"state": "destroyed"}}}
    assert (await _patch(client, pid, shots[1]["id"], {"shot_state": destroyed})).status_code == 200
    replacement = {"props": {"prop_teacup#2": {"state": "on_surface", "surface": "the table", "replaces": "prop_teacup#1"}}}
    assert (await _patch(client, pid, shots[2]["id"], {"shot_state": replacement})).status_code == 200
    cleared = await _patch(client, pid, shots[1]["id"], {"shot_state": {}})
    assert cleared.status_code == 422 and "prop_state_invalid" in cleared.text
    # An unrelated edit is still accepted.
    assert (await _patch(client, pid, shots[0]["id"], {"emotion": "calm"})).status_code == 200


async def test_a_pov_shot_without_its_source_blocks_the_first_frame(client: AsyncClient) -> None:  # noqa: F811
    pid = (await client.post("/api/v1/projects", json={"name": "Pov", "style_preset": "anime"})).json()["id"]
    script = V2_EXAMPLE.replace("    Góc máy: low\n", "    Góc máy: pov\n")
    assert (await client.post(f"/api/v1/projects/{pid}/scripts/import",
                              json={"raw_content": script, "auto_apply_proposal": True})).status_code == 201
    stairs = (await client.get(f"/api/v1/projects/{pid}/shots")).json()[1]
    assert ("POV_SOURCE_MISSING", "blocker") in [(i["code"], i["severity"]) for i in stairs["lint_report"]]
    connection = (await client.post("/api/v1/connections", json={
        "name": "gw", "provider_type": "muse2api", "base_url": "http://127.0.0.1:9", "api_key": "k"})).json()["id"]
    single = await client.post(f"/api/v1/projects/{pid}/shots/{stairs['id']}/first-frame-image", json={"connection_id": connection})
    assert single.status_code == 422 and "shot_state_blocked" in single.text
    batch = await client.post(f"/api/v1/projects/{pid}/first-frame-images",
                              json={"connection_id": connection, "skip_logic_review": True, "shot_ids": [stairs["id"]]})
    assert batch.status_code in (200, 202), batch.text
    assert batch.json()["skipped"] == [{"shot_id": stairs["id"], "reason": "shot_state_blocker"}]

    pov = {"pov": {"character": CONAN, "visible_regions": ["left_hand", "right_hand"]}}
    assert (await _patch(client, pid, stairs["id"], {"shot_state": pov})).status_code == 200
    view = (await client.get(f"/api/v1/projects/{pid}/shots/{stairs['id']}/state")).json()
    conan = next(c for c in view["characters"] if c["code"] == CONAN)
    assert (conan["clip_regions"], conan["regions_source"], conan["face_view"]) == (["left_hand", "right_hand"], "pov", "none")
    assert "POV_SOURCE_MISSING" not in [i["code"] for i in view["issues"]]
    unknown = {"pov": {"character": "char_nobody"}}
    assert (await _patch(client, pid, stairs["id"], {"shot_state": unknown})).status_code == 422


async def test_leaving_the_cast_drops_the_characters_state(client: AsyncClient) -> None:  # noqa: F811
    pid, shots = await _project(client)
    stairs = shots[1]
    state = {"characters": {CONAN: {"camera_view": {"angle": "back"}}, "char_ran_mori": {"camera_view": {"angle": "back"}}}}
    assert (await _patch(client, pid, stairs["id"], {"shot_state": state})).status_code == 200
    cast = [c for c in stairs["subject_codes"] if c != CONAN]
    assert (await _patch(client, pid, stairs["id"], {"subject_codes": cast})).status_code == 200
    listed = {s["id"]: s for s in (await client.get(f"/api/v1/projects/{pid}/shots")).json()}
    assert list(listed[stairs["id"]]["shot_state"]["characters"]) == ["char_ran_mori"]



async def test_outfits_start_from_the_active_one_and_carry_through_scenes(client: AsyncClient) -> None:  # noqa: F811
    pid, shots = await _project(client)
    ran = "char_ran_mori"
    upgraded = await client.post(f"/api/v1/projects/{pid}/story-bible/{ran}/dna/upgrade", json={"dry_run": False})
    assert upgraded.status_code == 200, upgraded.text
    scenes = (await client.get(f"/api/v1/projects/{pid}/scenes")).json()
    assert [s["outfits"] for s in scenes] == [{ran: "episode"}, {ran: "episode"}]
    view = (await client.get(f"/api/v1/projects/{pid}/shots/{shots[3]['id']}/state")).json()
    assert next((c["outfit_id"], c["outfit_source"]) for c in view["characters"] if c["code"] == ran) == ("episode", "active")
    # Version-1 characters have no outfit ids: their outfit stays unknown (the legacy text still applies).
    conan = next(c for c in view["characters"] if c["code"] == CONAN)
    assert (conan["outfit_id"], conan["outfit_source"]) == (None, "none")
