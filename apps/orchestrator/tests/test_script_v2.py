"""MuseFlow Script v2: strict parsing and validation (docs/SCRIPT_FORMAT_V2.md)."""
from __future__ import annotations

import pytest

from muse_orchestrator.services.script_parser import ScriptAnalyzerService, ScriptValidationError
from muse_orchestrator.services.script_v2 import V2_EXAMPLE, analyze_v2, is_v2

EXAMPLE = V2_EXAMPLE


def _codes(text: str, frame: tuple[str, int] | None = None) -> list[tuple[str, str]]:
    return [(issue.level, issue.code) for issue in analyze_v2(text, frame).issues]


def test_documented_example_is_valid_v2() -> None:
    assert is_v2(EXAMPLE)
    assert analyze_v2(EXAMPLE, ("16:9", 24)).issues == []


def test_example_builds_locks_scenes_and_shots() -> None:
    proposal = ScriptAnalyzerService.analyze_script(EXAMPLE, frame=("16:9", 24))
    assert proposal.warnings == []
    chars = {c["code_name"]: c for c in proposal.characters}
    assert list(chars) == ["char_conan_edogawa", "char_kogoro_mori", "char_ran_mori", "char_yuka_kobayashi"]
    conan = chars["char_conan_edogawa"]
    assert conan["display_name"] == "Conan Edogawa"
    assert conan["immutable_traits"].endswith("acting: observant, calm, restrained expressions")
    assert conan["mutable_attributes"]["current_outfit"].startswith("red bow tie")
    assert conan["mutable_attributes"]["voice"] == "young boy, clear and composed, Vietnamese"
    [room] = proposal.locations
    assert room["code_name"] == "loc_living_room"
    assert "fireplace on the RIGHT wall" in room["immutable_traits"]
    assert room["mutable_attributes"]["lighting_rule"].startswith("warm fireplace")
    assert proposal.props[0]["code_name"] == "prop_teacup"
    style = proposal.style
    assert style["display_name"] == "2D Japanese detective anime, cel-shading"
    assert style["immutable_traits"].endswith("the camera performs only the described movement.")
    assert style["mutable_attributes"]["audio_in_video"] is True
    assert style["mutable_attributes"]["negative_constraints"][0] == "bad anatomy"

    [scene] = proposal.scenes
    assert scene["location_code"] == "loc_living_room"
    assert scene["time_of_day"] == "night, storm outside, 9:00 PM"
    clock, stairs = proposal.shots
    assert clock["subject_codes"] == []
    assert clock["shot_size"] == "close_up"
    assert clock["camera_motion"] == "static"
    assert clock["duration_seconds"] == 4.0
    assert clock["shot_negative_prompt"] == "wrong clock time"
    assert clock["dialogue_lines"] == [
        {"speaker": "NARRATOR", "at": 0.5, "off_screen": True, "delivery": "chậm", "text": "Đúng chín giờ tối."}
    ]
    assert stairs["subject_codes"] == [
        "char_yuka_kobayashi", "char_kogoro_mori", "char_ran_mori", "char_conan_edogawa",
    ]
    assert stairs["camera_angle"] == "low"
    assert stairs["camera_motion"] == "slow pan right"
    assert stairs["outfit_overrides"] == {"char_kogoro_mori": "light gray suit still damp from the rain"}
    assert stairs["prop_codes"] == ["prop_teacup"]
    assert stairs["continuity_notes"] == "Setting: night, storm outside, 9:00 PM"
    assert stairs["continuity_mode"] == "standard"
    assert stairs["audio_notes"] == "muffled crash upstairs, short scream, porcelain shattering; music: tense strings rise"
    assert stairs["dialogue"] == "Yuka Kobayashi: Chú Daiki…!"
    assert stairs["dialogue_lines"][0]["delivery"] == "hoảng hốt, nhanh"


def test_validation_errors_stop_the_import_with_every_issue() -> None:
    broken = EXAMPLE.replace("Nhân vật: YUKA_KOBAYASHI,", "Nhân vật: YUKA,").replace(
        "Cỡ cảnh: close-up", "Cỡ cảnh: giant"
    )
    with pytest.raises(ScriptValidationError) as caught:
        ScriptAnalyzerService.analyze_script(broken)
    codes = {issue["code"] for issue in caught.value.issues if issue["level"] == "error"}
    assert codes == {"V2_UNKNOWN_CODE", "V2_BAD_VOCAB", "V2_SPEAKER_NOT_IN_CAST"}
    first = caught.value.issues[0]
    assert first["line"] and first["shot"]
    assert "more error" in str(caught.value)


@pytest.mark.parametrize(
    ("old", "new", "expected"),
    [
        ("CẢNH 1 (0:00–0:10)", "CẢNH 1 (0:00–0:12)", ("error", "V2_DURATION_MISMATCH")),
        ("Chuyển động máy: pan right, slow", "Chuyển động máy: pan", ("error", "V2_BAD_VOCAB")),
        ("Chuyển động máy: pan right, slow", "Chuyển động máy: static up", ("error", "V2_BAD_VOCAB")),
        ("  Giọng: young woman, soft and anxious, Vietnamese\n", "", ("error", "V2_VOICE_MISSING")),
        ('"Chú Daiki…!"', '"' + "chữ " * 20 + '"', ("error", "V2_LINE_TOO_LONG")),
        ("2.5s YUKA_KOBAYASHI", "7s YUKA_KOBAYASHI", ("error", "V2_LINE_AFTER_END")),
        ("    Nối khung: cắt\n\n  SHOT 1.2", "    Nối khung: nối tiếp\n\n  SHOT 1.2", ("error", "V2_LINK_WITHOUT_PREVIOUS")),
        ("Khung đầu: pendulum mid-swing, hands at 9:00", "Khung đầu: —", ("warning", "V2_FRAME_STATE_MISSING")),
        ("4–6s she drops", "4–5s she drops", ("warning", "V2_BEATS_GAP")),
        ("Bối cảnh: LIVING_ROOM |", "Bối cảnh: KITCHEN |", ("error", "V2_UNKNOWN_CODE")),
        ("Thời gian", "x", None),
    ],
)
def test_single_rule(old: str, new: str, expected: tuple[str, str] | None) -> None:
    text = EXAMPLE.replace(old, new)
    issues = _codes(text, ("16:9", 24))
    if expected is None:
        assert issues == []
    else:
        assert expected in issues, issues


def test_beats_gap_rule_only_counts_timed_beats() -> None:
    text = EXAMPLE.replace("Hành động: 0–4s three resonant", "Hành động: three resonant")
    assert _codes(text) == []


def test_continued_shot_needs_frames_and_warns_across_sets() -> None:
    text = EXAMPLE.replace(
        "    Nhạc: tense strings rise\n    Nối khung: cắt",
        "    Nhạc: tense strings rise\n    Nối khung: nối tiếp",
    )
    assert _codes(text) == []
    proposal = ScriptAnalyzerService.analyze_script(text)
    assert proposal.shots[1]["continuity_mode"] == "frame_chain"
    no_end = text.replace("Khung cuối: pendulum at the end of its swing", "Khung cuối: —")
    assert ("error", "V2_LINK_NEEDS_FRAMES") in _codes(no_end)


def test_frame_mismatch_and_order_and_unknown_keys() -> None:
    assert ("warning", "V2_FRAME_MISMATCH") in _codes(EXAMPLE, ("9:16", 60))
    assert ("error", "V2_ORDER") in _codes(EXAMPLE.replace("SHOT 1.2 (6s)", "SHOT 1.3 (6s)"))
    assert ("warning", "V2_UNKNOWN_KEY") in _codes(EXAMPLE.replace("Nhạc:", "Nhac sai:"))
    assert ("error", "V2_DUPLICATE_CODE") in _codes(EXAMPLE.replace("TEACUP: white", "LIVING_ROOM: white"))


def test_vietnamese_aliases_and_off_screen_speaker() -> None:
    text = (
        EXAMPLE.replace("Cỡ cảnh: medium-wide", "Cỡ cảnh: trung toàn")
        .replace("Góc máy: low", "Góc máy: góc thấp")
        .replace("Chuyển động máy: pan right, slow", "Chuyển động máy: lia ngang sang phải nhanh")
        .replace("2.5s YUKA_KOBAYASHI (hoảng hốt, nhanh)", "2.5s CONAN_EDOGAWA (ngoài khung) (thì thầm)")
    )
    stairs = ScriptAnalyzerService.analyze_script(text).shots[1]
    assert stairs["shot_size"] == "medium_wide"
    assert stairs["camera_angle"] == "low"
    assert stairs["camera_motion"] == "fast pan right"
    assert stairs["dialogue_lines"][0]["off_screen"] is True
    assert stairs["dialogue_lines"][0]["delivery"] == "thì thầm"


def test_scripts_without_the_marker_keep_the_lenient_analyzer() -> None:
    assert not is_v2("SCENE 1: Roof\nSHOT 1: a\n")
    proposal = ScriptAnalyzerService.analyze_script("SCENE 1: Roof\nSHOT 1: a\n")
    assert proposal.shots[0]["location_code"] == "loc_roof"


_CONAN_APPEARANCE = "  Ngoại hình: small 7-year-old boy, spiky black hair, blue eyes, large black-rimmed glasses\n"
_CONAN_DNA = (
    "  Phụ kiện nhận diện: large round black-rimmed glasses\n"
    "  Khuôn mặt: round child face, small simple nose\n"
    "  Mắt: large blue eyes\n"
    "  Tóc: dark brown spiky hair with a cowlick at the crown\n"
    "  Vóc dáng: small, child proportions\n"
    "  Độ tuổi cảm nhận: 7 years old\n"
    "  Biểu cảm: calm, sharp when thinking\n"
)


def _conan(result) -> dict:
    return next(c for c in result.characters if c["code_name"] == "char_conan_edogawa")


def test_character_dna_compiles_in_a_fixed_order_and_is_kept_structured() -> None:
    result = analyze_v2(EXAMPLE.replace(_CONAN_APPEARANCE, _CONAN_DNA), ("16:9", 24))
    assert result.errors == [] and result.issues == []
    conan = _conan(result)
    # Written out of order in the script, compiled in CHAR_DNA_FIELDS order, then the acting cue.
    assert conan["immutable_traits"] == (
        "face: round child face, small simple nose; eyes: large blue eyes; "
        "hair: dark brown spiky hair with a cowlick at the crown; build: small, child proportions; "
        "apparent age: 7 years old; signature expression: calm, sharp when thinking; "
        "signature detail: large round black-rimmed glasses; acting: observant, calm, restrained expressions"
    )
    assert conan["mutable_attributes"]["dna"]["signature_detail"] == "large round black-rimmed glasses"


def test_partial_dna_warns_and_a_character_without_any_look_is_an_error() -> None:
    partial = EXAMPLE.replace(_CONAN_APPEARANCE, "  Mắt: large blue eyes\n  Tóc: dark brown spiky hair\n")
    issues = analyze_v2(partial, ("16:9", 24)).issues
    assert [(i.level, i.code) for i in issues] == [("warning", "V2_DNA_INCOMPLETE")]
    assert "Khuôn mặt" in issues[0].message and "Phụ kiện nhận diện" in issues[0].message
    assert _conan(analyze_v2(partial)).get("immutable_traits", "").startswith("eyes: large blue eyes; hair:")

    without_look = EXAMPLE.replace(_CONAN_APPEARANCE, "")
    assert ("error", "V2_MISSING_FIELD") in _codes(without_look, ("16:9", 24))


def test_appearance_and_dna_together_keep_the_appearance_first() -> None:
    both = EXAMPLE.replace(_CONAN_APPEARANCE, _CONAN_APPEARANCE + "  Phụ kiện nhận diện: silver wristwatch\n")
    traits = _conan(analyze_v2(both))["immutable_traits"]
    assert traits.startswith("small 7-year-old boy") and "; signature detail: silver wristwatch;" in traits


def test_shot_emotion_and_lighting_are_parsed() -> None:
    marker = "  SHOT 1.1 ("
    at = EXAMPLE.index(marker)
    line_end = EXAMPLE.index("\n", at)
    script = (
        EXAMPLE[: line_end + 1]
        + "    Cảm xúc: tense, eyes wide\n    Ánh sáng: a white lightning flash fills the room\n"
        + EXAMPLE[line_end + 1 :]
    )
    result = analyze_v2(script, ("16:9", 24))
    assert result.errors == []
    first = result.shots[0]
    assert (first["emotion"], first["lighting"]) == ("tense, eyes wide", "a white lightning flash fills the room")
    assert (result.shots[1]["emotion"], result.shots[1]["lighting"]) == ("", "")
