"""Story logic in the prompts (services/shot_logic.py), on the "Vé tàu lúc 21:47" faults of 2026-12-10."""
from __future__ import annotations

from dataclasses import replace
from types import SimpleNamespace

from muse_orchestrator.services.prompt_compiler import (
    CharacterLock,
    LocationLock,
    PromptCompiler,
    ShotSpec,
    StyleBibleLock,
    motion_prompt,
)
from muse_orchestrator.services.reference_prompts import shot_first_frame_prompt
from muse_orchestrator.services.shot_logic import (
    SHELTER_WEATHER_RULE,
    entering_characters,
    hidden_props,
    out_of_frame,
    present_in,
    set_logic_issues,
    sheltered_and_wet,
)

PLATFORM = (
    "open platform under a short sloped roof; ticket office window with a warm lit counter on the LEFT; "
    "long wooden bench in the CENTER under the roof; iron lamp post with an amber lamp on the RIGHT; "
    "single rail track along the BACK edge; old station clock above the ticket window reading 21:40"
)
CHARS = {
    "char_akira_seno": CharacterLock("char_akira_seno", "Akira Seno", "", ""),
    "char_hana_kirishima": CharacterLock("char_hana_kirishima", "Hana Kirishima", "", ""),
}
SHOT_21 = ShotSpec(
    shot_id="s21", scene_id="c2", sequence_index=4, subject_ids=["char_akira_seno", "char_hana_kirishima"],
    location_id="loc_station_platform", shot_size="medium_wide", camera_angle="eye_level", camera_motion="static",
    composition=("Akira seated on the bench screen-left holding the ticket; Hana steps out of the ticket office "
                 "door screen-right holding the lantern"),
    action="0–2s the office door opens and Hana steps out with the lantern; 2–5s she walks toward the bench",
    action_start="Akira sits on the bench holding the ticket; the ticket office door opens at screen-right",
    action_end="", continuity_notes="", duration_seconds=5,
    screen_direction="AKIRA_SENO: screen-left; HANA_KIRISHIMA: screen-right, walks screen-left",
)
SHOT_12 = replace(
    SHOT_21, shot_id="s12", subject_ids=["char_akira_seno"], prop_ids=["prop_train_ticket"],
    composition="Akira frame center beside the bench, lamp post soft in the background frame right",
    action=("0–2s Akira leans the closed umbrella against the bench and sits down; 2–5s he notices something "
            "under the bench and leans forward to reach for it"),
    action_start="Akira stands beside the bench, lowering and closing his umbrella",
    screen_direction="AKIRA_SENO: center, looks down",
)


def test_a_character_the_action_brings_in_is_not_there_at_the_start() -> None:
    cast = [("char_akira_seno", "Akira Seno"), ("char_hana_kirishima", "Hana Kirishima")]
    beats = ["0–2s the office door opens and Hana steps out with the lantern", "2–5s she walks toward the bench"]
    assert entering_characters(cast, beats, SHOT_21.action_start) == {"char_hana_kirishima": beats[0]}
    # Named in the opening as not there yet: still an entrance.
    assert entering_characters(cast, beats, "the staff door is still closed; Hana is not visible") == {
        "char_hana_kirishima": beats[0]}
    # Shown in the opening, or only leaving: no entrance.
    assert entering_characters(cast, beats, "Hana stands in the doorway") == {}
    assert entering_characters(cast, ["0–5s Akira leaves the platform"], "Akira sits") == {}


def test_a_prop_found_somewhere_starts_hidden_there() -> None:
    props = [("prop_train_ticket", "Train Ticket")]
    assert hidden_props(props, SHOT_12.action, SHOT_12.action_start) == {"prop_train_ticket": "under the bench"}
    assert hidden_props(props, SHOT_12.action, "Akira holds the train ticket") == {}
    assert hidden_props(props, "0–5s he sits under the roof", "") == {}


def test_rain_stays_off_a_covered_platform() -> None:
    assert sheltered_and_wet(PLATFORM, "night, steady rain")
    assert not sheltered_and_wet(PLATFORM, "night, clear sky")
    assert not sheltered_and_wet("open field", "steady rain")


def test_set_elements_must_exist_and_keep_their_side() -> None:
    codes = [code for code, _ in set_logic_issues(PLATFORM, [SHOT_21.composition, SHOT_21.action])]
    # No door in the set; the ticket office is on the LEFT, the shot puts it at screen-right.
    assert codes == ["SET_ELEMENT_UNDEFINED", "SET_SIDE_CONFLICT"]
    assert set_logic_issues(PLATFORM, ["Akira on the bench under the lamp post"]) == []


def test_the_motion_prompt_says_who_comes_in_where_props_hide_and_where_rain_falls() -> None:
    entering = motion_prompt(SHOT_21, "", [], False, CHARS)
    assert ("Exactly two people in this shot by its end. At the start: Akira Seno at screen-left. Hana Kirishima "
            "is not in the first frame and only comes in as the action says") in entering
    hidden = motion_prompt(SHOT_12, "", [], False, CHARS, sheltered=True)
    assert "The train ticket starts hidden under the bench: it is not on any seat" in hidden
    assert SHELTER_WEATHER_RULE in hidden
    assert SHELTER_WEATHER_RULE not in motion_prompt(SHOT_12, "", [], False, CHARS)


def test_the_compiler_reports_set_logic_and_turns_on_the_shelter_rule() -> None:
    loc = LocationLock("loc_station_platform", "Small-town rail platform at night", PLATFORM,
                       "cold blue rain light beyond the roof edge", "night, steady rain")
    result = PromptCompiler.compile_and_lint(
        shot=SHOT_21, style=StyleBibleLock("anime", "clean", "navy", []), characters=CHARS,
        locations={"loc_station_platform": loc}, available_assets=set(),
    )
    codes = {i.code for i in result.lint_issues}
    assert {"SET_ELEMENT_UNDEFINED", "SET_SIDE_CONFLICT"} <= codes
    assert SHELTER_WEATHER_RULE in result.motion_prompt


def _entry(code: str, kind: str, name: str, traits: str, **attrs) -> SimpleNamespace:
    return SimpleNamespace(code_name=code, entry_type=kind, display_name=name, immutable_traits=traits,
                           mutable_attributes=attrs, reference_asset_ids=[])


def test_the_first_frame_leaves_out_who_comes_in_and_what_is_still_hidden() -> None:
    entries = {
        "char_akira_seno": _entry("char_akira_seno", "character", "Akira Seno", "boy, auburn hair"),
        "char_hana_kirishima": _entry("char_hana_kirishima", "character", "Hana Kirishima", "woman, station cap"),
        "loc_station_platform": _entry("loc_station_platform", "location", "Small-town rail platform at night",
                                       PLATFORM, lighting_rule="cold blue rain light beyond the roof edge"),
        "prop_train_ticket": _entry("prop_train_ticket", "prop", "Train Ticket", 'cream ticket "21:47"'),
    }
    shot = SimpleNamespace(
        first_frame_prompt="", composition=SHOT_21.composition, action=SHOT_21.action,
        action_start=SHOT_21.action_start, shot_size="medium_wide", camera_angle="eye_level",
        subject_codes=SHOT_21.subject_ids, outfit_overrides={}, location_code="loc_station_platform",
        prop_codes=[], lighting="", emotion="",
    )
    prompt = shot_first_frame_prompt(shot, entries, None)
    assert "Hana Kirishima is not in this frame yet: they come in later" in prompt
    assert "Only these characters are in the frame: Akira Seno. Nobody else appears." in prompt
    assert "Hana Kirishima: woman" not in prompt
    assert SHELTER_WEATHER_RULE in prompt

    found = SimpleNamespace(**{**vars(shot), "subject_codes": ["char_akira_seno"], "prop_codes": ["prop_train_ticket"],
                               "action": SHOT_12.action, "action_start": SHOT_12.action_start,
                               "composition": SHOT_12.composition})
    assert "Prop, Train Ticket: not visible in this frame; it is hidden under the bench." in shot_first_frame_prompt(
        found, entries, None)


def test_what_an_entering_character_carries_comes_in_with_them() -> None:
    from muse_orchestrator.services.shot_logic import props_coming_in

    entering = {"char_hana_kirishima": "0–2s the office door opens and Hana steps out with the lantern"}
    props = [("prop_hand_lantern", "Hand Lantern"), ("prop_train_ticket", "Train Ticket")]
    assert props_coming_in(props, entering, {"char_hana_kirishima": "Hana Kirishima"}) == {
        "prop_hand_lantern": "Hana Kirishima"}
    prompt = motion_prompt(replace(SHOT_21, prop_ids=["prop_hand_lantern"]), "", [], False, CHARS)
    assert "The hand lantern is not in the first frame: it comes in with Hana Kirishima." in prompt

    entries = {
        "char_akira_seno": _entry("char_akira_seno", "character", "Akira Seno", "boy"),
        "char_hana_kirishima": _entry("char_hana_kirishima", "character", "Hana Kirishima", "woman"),
        "prop_hand_lantern": _entry("prop_hand_lantern", "prop", "Hand Lantern", "brass lantern"),
    }
    shot = SimpleNamespace(
        first_frame_prompt="", composition=SHOT_21.composition, action=SHOT_21.action,
        action_start=SHOT_21.action_start, shot_size="medium_wide", camera_angle="eye_level",
        subject_codes=SHOT_21.subject_ids, outfit_overrides={}, location_code="", prop_codes=["prop_hand_lantern"],
        lighting="", emotion="",
    )
    frame = shot_first_frame_prompt(shot, entries, None, screen_direction=SHOT_21.screen_direction)
    assert "Prop, Hand Lantern: not in this frame; it comes in later with Hana Kirishima." in frame
    direction = next(line for line in frame.splitlines() if line.startswith("Screen direction"))
    assert "AKIRA_SENO" in direction and "HANA" not in direction


def test_a_prop_that_first_appears_in_a_chained_shot_is_flagged() -> None:
    before = replace(SHOT_12, shot_id="s11", prop_ids=[], continuity_mode="standard")
    chained = replace(SHOT_12, continuity_mode="frame_chain", previous_shot_id="s11")
    style = StyleBibleLock("anime", "clean", "navy", [])
    lint = PromptCompiler.compile_and_lint(shot=chained, style=style, characters=CHARS, locations={},
                                           available_assets=set(), previous_shot=before).lint_issues
    assert [i.code for i in lint if i.code == "FRAME_CHAIN_NEW_PROP"] == ["FRAME_CHAIN_NEW_PROP"]
    planted = replace(before, prop_ids=["prop_train_ticket"])
    again = PromptCompiler.compile_and_lint(shot=chained, style=style, characters=CHARS, locations={},
                                            available_assets=set(), previous_shot=planted).lint_issues
    assert "FRAME_CHAIN_NEW_PROP" not in {i.code for i in again}


def test_verbs_are_not_set_elements() -> None:
    # "lifts the key" once read as an elevator the set lacks (Gemini script test, 2026-12-11).
    assert set_logic_issues(PLATFORM, ["2–5s his hand reaches into the light and lifts the key"]) == []


def test_a_character_sheet_draws_looks_not_acting_or_other_props() -> None:
    from muse_orchestrator.services.reference_prompts import REFERENCE_PROPS_RULE, bible_reference_prompt

    boy = _entry("char_minh", "character", "Minh",
                 "face: round face; eyes: large dark brown eyes; signature expression: relieved when smiling; "
                 "signature detail: yellow backpack; acting: polite small bow",
                 current_outfit="dark blue rain jacket")
    style = SimpleNamespace(display_name="2D anime", immutable_traits="cel shading",
                            mutable_attributes={"color_palette": "indigo; one brass gold accent on the house key"})
    prompt = bible_reference_prompt(boy, style)
    assert "Appearance: face: round face; eyes: large dark brown eyes; signature detail: yellow backpack." in prompt
    assert "bow" not in prompt and "smiling" not in prompt
    assert "eyes open, calm neutral expression" in prompt
    assert REFERENCE_PROPS_RULE in prompt
    # The palette's prop clause stays out of a character sheet once the film's props are known.
    assert "house key" in prompt
    clean = bible_reference_prompt(boy, style, ["House Key", "house key"])
    assert "house key" not in clean.lower() and "palette: indigo" in clean


# The 2026-12-11 Gemini film ("Chìa khóa trong mưa"): shot 2.2 drew the key already in Minh's hand and
# Ba Lan's hands holding the flashlight; shot 1.1 left out the bag Minh carries.
INSERT_OPENING = ("the warm flashlight beam from screen-right rests on the brass house key and red cord lying "
                  "on the wet stone floor, with the flashlight itself out of frame")


def test_a_thing_the_opening_keeps_out_of_frame_is_not_drawn() -> None:
    props = [("prop_house_key", "House Key"), ("prop_pocket_flashlight", "Pocket Flashlight")]
    assert out_of_frame(props, INSERT_OPENING) == {"prop_pocket_flashlight"}
    entries = {
        "char_minh_boy": _entry("char_minh_boy", "character", "Minh", "boy, short black hair"),
        "char_ba_lan": _entry("char_ba_lan", "character", "Bà Lan", "elderly woman, grey bun"),
        "prop_house_key": _entry("prop_house_key", "prop", "House Key", "small brass key on a red cord"),
        "prop_pocket_flashlight": _entry("prop_pocket_flashlight", "prop", "Pocket Flashlight", "black flashlight"),
    }
    shot = SimpleNamespace(
        first_frame_prompt="", action_start=INSERT_OPENING, shot_size="close_up", camera_angle="high",
        composition="hands only; the flashlight beam enters from screen-right onto the key",
        action="0–2s the beam holds over the key; 2–5s Minh's right hand reaches into the light and lifts the key",
        subject_codes=["char_minh_boy", "char_ba_lan"], outfit_overrides={}, location_code="",
        prop_codes=["prop_house_key", "prop_pocket_flashlight"], lighting="", emotion="",
    )
    prompt = shot_first_frame_prompt(shot, entries, None, previous_end="Bà Lan holds the lit flashlight")
    assert "Prop, Pocket Flashlight: not visible in this frame" in prompt
    assert "black flashlight" not in prompt
    # The insert never names her: only her light is there.
    assert "Bà Lan is outside this frame" in prompt
    assert "Only the hands of Minh are in the frame" in prompt
    assert "Where this shot's opening differs" in prompt


def test_an_absent_word_hides_only_what_it_is_said_of() -> None:
    opening = ("Minh steps into the rain holding a white plastic bag in his left hand, his right hand near his "
               "jacket pocket with the brass house key hidden inside")
    assert present_in(opening, "Plastic Bag", "prop_plastic_bag")
    assert not present_in(opening, "House Key", "prop_house_key")
    assert not present_in("Hana, not yet visible, waits behind the door", "Hana Kirishima", "char_hana_kirishima")


async def test_the_first_frame_state_is_the_one_the_shot_opens_with() -> None:
    from muse_orchestrator.services.continuity_state import scene_carried

    shots = [SimpleNamespace(project_id="p", scene_id="c", sequence_index=i, continuity_state=state,
                             screen_direction="")
             for i, state in enumerate(["BA_LAN: holding the lit flashlight", "MINH: holding the key in his right hand"])]
    repo = SimpleNamespace(list_project_shots=lambda _pid: _async(shots))
    assert await scene_carried(repo, shots[1], at_opening=True) == ("BA_LAN: holding the lit flashlight", "")
    assert (await scene_carried(repo, shots[1]))[0].endswith("MINH: holding the key in his right hand")


async def _async(value):
    return value
