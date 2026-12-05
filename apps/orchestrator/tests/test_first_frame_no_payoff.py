"""The opening frame does not draw the shot's reveal before it happens (2026-12-05 A/B run)."""
from __future__ import annotations

from types import SimpleNamespace

from muse_orchestrator.services.reference_prompts import (
    HANDS_ONLY_FRAMING,
    NOT_READABLE_YET,
    OPENING_ONLY_RULE,
    shot_first_frame_prompt,
)

TICKET = SimpleNamespace(
    display_name="Train Ticket", mutable_attributes={},
    immutable_traits='small cream paper train ticket with a red round stamp and a smudged ink time "21:47"',
)
ENTRIES = {"prop_train_ticket": TICKET}


def _shot(**fields) -> SimpleNamespace:
    base = dict(
        first_frame_prompt="", action="0–2s Akira turns the ticket; 2–5s his thumb reveals the time",
        action_start="Akira's hands hold the ticket, the red stamp visible", shot_size="close_up",
        camera_angle="high", composition="", subject_codes=[], outfit_overrides={}, location_code="",
        prop_codes=["prop_train_ticket"], emotion="", lighting="",
    )
    return SimpleNamespace(**{**base, **fields})


def test_writing_on_a_prop_stays_unreadable_until_the_opening_shows_it() -> None:
    prompt = shot_first_frame_prompt(_shot(), ENTRIES, None)
    assert "21:47" not in prompt
    assert f"a smudged ink time {NOT_READABLE_YET}" in prompt and "red round stamp" in prompt


def test_writing_the_opening_names_is_kept() -> None:
    shown = _shot(action_start='Akira holds the ticket up; its time "21:47" is readable')
    assert '"21:47"' in shot_first_frame_prompt(shown, ENTRIES, None).split("Prop, Train Ticket:")[1]
    explicit = _shot(first_frame_prompt="Close-up of the ticket reading 21:47")
    assert '"21:47"' in shot_first_frame_prompt(explicit, ENTRIES, None)


def test_a_composition_is_followed_by_the_opening_only_rule() -> None:
    shot = _shot(composition="Akira seated screen-left; Hana steps out of the ticket office door screen-right")
    lines = shot_first_frame_prompt(shot, ENTRIES, None).split("\n")
    at = next(i for i, line in enumerate(lines) if line.startswith("Composition:"))
    assert lines[at + 1] == OPENING_ONLY_RULE
    assert OPENING_ONLY_RULE not in shot_first_frame_prompt(_shot(), ENTRIES, None)


AKIRA = SimpleNamespace(display_name="Akira Seno", immutable_traits="auburn hair, round glasses", mutable_attributes={})


def test_a_hands_only_shot_frames_the_hands_and_shows_no_face() -> None:
    shot = _shot(composition="Akira's hands hold the cream ticket in the center, hands only",
                 subject_codes=["char_akira_seno"])
    prompt = shot_first_frame_prompt(shot, {**ENTRIES, "char_akira_seno": AKIRA}, None)
    assert f"Framing: close-up: {HANDS_ONLY_FRAMING}" in prompt
    assert "the face (or the object) fills" not in prompt
    assert "Only the hands of Akira Seno are in the frame; no face or head appears." in prompt
    assert "Keep each character's skin tone, sleeves and outfit" in prompt and "face, hair and outfit" not in prompt


def test_an_ordinary_close_up_keeps_its_framing_words() -> None:
    shot = _shot(composition="Akira looks down at the ticket", subject_codes=["char_akira_seno"])
    prompt = shot_first_frame_prompt(shot, {**ENTRIES, "char_akira_seno": AKIRA}, None)
    assert "close-up: the face (or the object) fills most of the frame" in prompt
    assert "Only these characters are in the frame: Akira Seno." in prompt
