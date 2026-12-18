"""The image-to-video prompt states framing, camera, cast and objects first (2026-12-05 A/B run)."""
from __future__ import annotations

from dataclasses import replace

from muse_orchestrator.services.prompt_compiler import (
    MOTION_PROMPT_OPENING,
    MOTION_PROMPT_VERSION,
    NO_INVENTED_TEXT_LINE,
    SILENT_SHOT_LINE,
    CharacterLock,
    ShotSpec,
    motion_prompt,
)

CHARS = {
    "char_akira_seno": CharacterLock("char_akira_seno", "Akira Seno", "", ""),
    "char_hana_kirishima": CharacterLock("char_hana_kirishima", "Hana Kirishima", "", ""),
}
TWO = ShotSpec(
    shot_id="s", scene_id="c", sequence_index=1, subject_ids=["char_akira_seno", "char_hana_kirishima"],
    location_id="l", shot_size="medium_wide", camera_angle="eye_level", camera_motion="static", composition="",
    action="0–2s the office door opens and Hana steps out", action_start="", action_end="", continuity_notes="",
    duration_seconds=5, prop_ids=["prop_hand_lantern", "prop_train_ticket"],
    screen_direction="AKIRA_SENO: screen-left, looks screen-right at HANA_KIRISHIMA; HANA_KIRISHIMA: screen-right, walks screen-left",
)


def test_the_priority_block_follows_the_opening_and_names_framing_camera_and_cast() -> None:
    prompt = motion_prompt(TWO, "", [], False, CHARS)
    priority = ("Top priority for this shot: a medium-wide shot at eye level; the camera does not move, zoom or "
                "push in. Exactly two people in this shot: Akira Seno at screen-left, Hana Kirishima at screen-right.")
    assert prompt.startswith(f"{MOTION_PROMPT_OPENING} {priority} Camera:")


def test_a_moving_camera_is_limited_to_its_move_and_a_hands_insert_never_tilts_to_a_face() -> None:
    insert = replace(TWO, subject_ids=["char_akira_seno"], shot_size="close_up", camera_angle="high",
                     camera_motion="push_in slow", composition="Akira's hands hold the ticket, hands only",
                     screen_direction="AKIRA_SENO: center, looks down", prop_ids=["prop_train_ticket"])
    prompt = motion_prompt(insert, "", [], False, CHARS)
    assert ("a close-up from a high angle; the camera only does this: push in slow, moving only a short distance at "
            "one even speed over the whole clip, and the last frame is still a close-up; it does not tilt or pan") in prompt
    assert "Exactly one person in this shot: Akira Seno in the centre." in prompt
    assert "never tilts up to a face" in prompt
    assert "never tilts up to a face" not in motion_prompt(TWO, "", [], False, CHARS)


def test_the_object_block_counts_props_and_keeps_writing_unchanged() -> None:
    prompt = motion_prompt(replace(TWO, prop_ids=["prop_teacup#1", "prop_teacup#2", "prop_hand_lantern"]), "", [], False, CHARS)
    assert "nothing appears, disappears, doubles or floats" in prompt
    assert "any writing or numbers on an object stay exactly the same" in prompt
    assert "In this shot: two teacups, one hand lantern." in prompt
    # It comes after the action beats, before the standing rules.
    assert prompt.index("Action:") < prompt.index("Objects stay") < prompt.index("Characters keep their screen positions")
    assert "In this shot:" not in motion_prompt(replace(TWO, prop_ids=[]), "", [], False, CHARS).split("Objects stay")[1]


def test_unknown_or_missing_data_degrades_quietly() -> None:
    bare = replace(TWO, shot_size="", camera_angle="", subject_ids=["char_kenji"], screen_direction="", prop_ids=[])
    prompt = motion_prompt(bare, "", [], False)
    assert "Top priority for this shot: the camera does not move, zoom or push in." in prompt
    assert "Exactly one person in this shot: Kenji." in prompt


def test_the_new_prompt_is_a_new_request_version() -> None:
    assert MOTION_PROMPT_VERSION == 7


def test_the_object_block_says_what_writing_on_a_prop_reads() -> None:
    props = {"prop_train_ticket": 'small cream ticket with a red stamp and a smudged ink time "21:47"',
             "prop_hand_lantern": "old brass railway hand lantern"}
    prompt = motion_prompt(TWO, "", [], False, CHARS, props)
    assert 'Whenever it can be read, the train ticket reads "21:47", and nothing else is written on it.' in prompt
    assert "hand lantern reads" not in prompt
    # A prop someone holds without being listed for the shot counts too.
    held = replace(TWO, prop_ids=[], prop_states={"prop_train_ticket": "in Akira's right hand"})
    assert 'the train ticket reads "21:47"' in motion_prompt(held, "", [], False, CHARS, props)
    assert "reads" not in motion_prompt(TWO, "", [], False, CHARS).split("Objects stay")[1].split("Characters keep")[0]


def test_a_pan_keeps_one_even_speed_without_an_end_size() -> None:
    prompt = motion_prompt(replace(TWO, camera_motion="pan right slow"), "", [], False, CHARS)
    assert "the camera only does this: pan right slow, at one even speed over the whole clip; it does not" in prompt
    assert "short distance" not in prompt
    # A sideways dolly keeps the subject's size; a dolly in does not.
    assert "short distance" not in motion_prompt(replace(TWO, camera_motion="dolly left"), "", [], False, CHARS)
    assert "short distance" in motion_prompt(replace(TWO, camera_motion="dolly_in slow"), "", [], False, CHARS)


def test_no_invented_writing_comes_after_the_object_block() -> None:
    prompt = motion_prompt(TWO, "", [], False, CHARS)
    assert prompt.index("Objects stay") < prompt.index(NO_INVENTED_TEXT_LINE) < prompt.index("Characters keep their")


def test_a_shot_without_on_screen_lines_is_silent() -> None:
    assert SILENT_SHOT_LINE in motion_prompt(TWO, "", [], False, CHARS)
    narrated = replace(TWO, dialogue_lines=[{"speaker": "NARRATOR", "text": "x", "at": 0}])
    assert SILENT_SHOT_LINE in motion_prompt(narrated, "", [], False, CHARS)
    off = replace(TWO, dialogue_lines=[{"speaker": "char_hana_kirishima", "text": "x", "at": 0, "off_screen": True}])
    assert SILENT_SHOT_LINE in motion_prompt(off, "", [], False, CHARS)
    spoken = replace(TWO, dialogue_lines=[{"speaker": "char_hana_kirishima", "text": "x", "at": 3}])
    assert SILENT_SHOT_LINE not in motion_prompt(spoken, "", [], False, CHARS)
    # A shot with no one in it has no mouths to close.
    assert SILENT_SHOT_LINE not in motion_prompt(replace(TWO, subject_ids=[]), "", [], False, CHARS)


def test_a_props_writing_is_confined_to_that_prop() -> None:
    props = {"prop_train_ticket": 'small cream ticket with a smudged ink time "21:47"'}
    prompt = motion_prompt(TWO, "", [], False, CHARS, props)
    assert 'the train ticket reads "21:47", and nothing else is written on it.' in prompt
    assert ("This writing appears only on the train ticket, once: no other object, sign, screen or card shows "
            "it or any other number.") in prompt
    assert "appears only on" not in motion_prompt(TWO, "", [], False, CHARS, {})


def test_a_listener_in_a_speaking_shot_is_told_to_stay_silent() -> None:
    # 2026-12-18: Khang answered "Ừ" although the script only gave him a nod.
    spoken = replace(TWO, dialogue_lines=[{"speaker": "char_hana_kirishima", "text": "x", "at": 1}])
    prompt = motion_prompt(spoken, "", [], False, CHARS)
    assert "Only the quoted lines are spoken; Akira Seno says nothing at all" in prompt
    assert "Hana Kirishima says nothing" not in prompt
    both = replace(spoken, dialogue_lines=[*spoken.dialogue_lines, {"speaker": "char_akira_seno", "text": "y", "at": 3}])
    assert "nothing at all" not in motion_prompt(both, "", [], False, CHARS)
