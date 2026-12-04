"""Screen direction carried across the cuts of a scene (MuseFlow v2 "Hướng")."""
from __future__ import annotations

from muse_orchestrator.services.screen_direction import direction_flips, for_cast, parse_direction, subject_key_for


def test_side_and_facing_are_read_per_subject() -> None:
    parsed = parse_direction(
        "CONAN: screen-right, looks screen-left at KENJI; KENJI: screen-left, walks screen-right; "
        "Ran: center, faces camera; Daiki: bên trái, nhìn sang phải; X: screen-left, back to camera; Y: tense"
    )
    assert parsed == {
        "conan": ("CONAN", "right", "left"),
        "kenji": ("KENJI", "left", "right"),
        "ran": ("Ran", "center", "camera"),
        "daiki": ("Daiki", "left", "right"),
        "x": ("X", "left", "away"),
        "y": ("Y", None, None),
    }
    # "phải" alone also means "must": it is a direction only after a verb.
    assert parse_direction("Conan: phải đứng yên") == {"conan": ("Conan", None, None)}


def test_a_flip_without_movement_is_reported() -> None:
    assert direction_flips("CONAN: screen-right", "CONAN: screen-left", "CONAN: screen-left") == [
        "CONAN: screen-right → screen-left"]
    # Walking across the frame, in either shot, makes the change intentional.
    assert direction_flips("CONAN: screen-right, walks screen-left", "CONAN: screen-left", "CONAN: screen-left") == []
    assert direction_flips("CONAN: screen-right", "CONAN: screen-left, walks", "CONAN: screen-left, walks") == []
    # Inherited unchanged, centre, or first mention: nothing to report.
    assert direction_flips("CONAN: screen-right", "CONAN: screen-right", "") == []
    assert direction_flips("CONAN: center", "CONAN: screen-left", "CONAN: screen-left") == []
    assert direction_flips("", "CONAN: screen-left", "CONAN: screen-left") == []


def test_a_character_is_found_by_code_or_name() -> None:
    direction = parse_direction("CONAN_EDOGAWA: screen-right; Kenji: screen-left")
    assert subject_key_for("char_conan_edogawa", "Conan Edogawa", direction) == "conan_edogawa"
    assert subject_key_for("char_kenji_sato", "Kenji Sato", direction) == "kenji"
    assert subject_key_for("char_ran_mori", "Ran Mori", direction) is None


def test_a_prompt_names_only_the_characters_in_the_shot() -> None:
    characters = [("char_conan", "Conan Edogawa"), ("char_kenji", "Kenji Yamada")]
    carried = "CONAN: screen-right, looks screen-left; KENJI: screen-left; library door: screen-left wall"
    assert for_cast(carried, [("char_conan", "Conan Edogawa")], characters) == (
        "CONAN: screen-right, looks screen-left; library door: screen-left wall")
    assert for_cast(carried, characters, characters) == carried


def test_cuts_that_change_side_on_purpose_are_not_flips() -> None:
    def flips(before: str, after: str) -> list[str]:
        return direction_flips(before, after, after)

    assert flips("A: screen-left", "A: screen-right, entering from screen-right") == []
    assert flips("A: screen-left, exiting screen-left", "A: screen-right") == []
    assert flips("A: hands only, reaching in from screen-left", "A: screen-right, looks screen-left") == []
    assert flips("A: screen-left", "A: screen-right, vượt trục") == []
    assert flips("A: screen-left", "A: screen-right, crosses the line") == []
    # Shot-reverse-shot and close-ups keep the sides of the axis: no exemption, and no false flag.
    two_shot = "A: screen-left, looks screen-right; B: screen-right, looks screen-left"
    assert direction_flips(two_shot, two_shot, "B: screen-right, looks screen-left") == []
    assert flips(two_shot, "A: screen-right, looks screen-left, close-up") == ["A: screen-left → screen-right"]
