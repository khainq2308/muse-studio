from __future__ import annotations

from muse_orchestrator.services.script_parser import ScriptAnalyzerService


def test_slugify_transliterates_vietnamese_diacritics() -> None:
    proposal = ScriptAnalyzerService.analyze_script(
        "SCENE 1: Quán Cà Phê Poirot\n"
        "SHOT 1: Nhân vật bước vào\n"
        "- Character: Đặng Thị Hà\n"
        "- Location: Phòng Khách\n"
        "SHOT 2: Nhìn quanh quán\n"
    )

    assert proposal.scenes[0]["location_code"] == "loc_quan_ca_phe_poirot"
    assert proposal.characters[0]["code_name"] == "char_dang_thi_ha"
    assert any(location["code_name"] == "loc_phong_khach" for location in proposal.locations)


def test_slugify_keeps_ascii_identifiers_unchanged() -> None:
    proposal = ScriptAnalyzerService.analyze_script(
        "SCENE 1: Detective Office\n"
        "SHOT 1: Conan investigates\n"
        "- Character: Conan Edogawa\n"
    )

    assert proposal.scenes[0]["location_code"] == "loc_detective_office"
    assert proposal.characters[0]["code_name"] == "char_conan_edogawa"


# --- behaviour of the analyzer (headings, scenes, characters, dialogue, boundaries) -----------

import pytest  # noqa: E402

from muse_orchestrator.services.script_parser import (  # noqa: E402
    DEFAULT_SHOT_DURATION_SECONDS,
    MAX_SCENE_INDEX,
    MAX_SCRIPT_CHARS,
    MAX_SCRIPT_LINE_CHARS,
    MAX_SHOT_DURATION_SECONDS,
    ScriptParseError,
    _CodeRegistry,
    _parse_kv_line,
    _slugify,
)


def _analyze(text: str):
    return ScriptAnalyzerService.analyze_script(text)


def test_scene_and_shot_headings_in_all_supported_spellings() -> None:
    proposal = _analyze(
        "# SCENE 1 - Rooftop\n"
        "## Shot 1: Wide view\n"
        "**SHOT 2**: Close up\n"
        "NODE 3 – Insert\n"
        "cú máy 4 — Cutaway\n"
        "CẢNH 2: Ga tàu\n"
        "SHOT 5\n"
    )
    assert [(s["scene_index"], s["title"]) for s in proposal.scenes] == [(1, "Rooftop"), (2, "Ga tàu")]
    assert [(s["sequence_index"], s["title"], s["scene_index"]) for s in proposal.shots] == [
        (1, "Wide view", 1),
        (2, "Close up", 1),
        (3, "Insert", 1),
        (4, "Cutaway", 1),
        (5, "Shot 5", 2),  # empty title falls back to "Shot <n>" and joins the latest scene
    ]
    assert proposal.warnings == []


def test_scene_without_title_gets_a_default_title_and_location() -> None:
    proposal = _analyze("SCENE 7\nSHOT 1: x\n")
    scene = proposal.scenes[0]
    assert scene["scene_index"] == 7
    assert scene["title"] == "Scene 7"
    assert scene["location_code"] == "loc_scene_7"


def test_scene_location_is_the_title_prefix_before_a_dash() -> None:
    proposal = _analyze("SCENE 1: Police Station - Night Interrogation\nSHOT 1: x\n")
    assert proposal.scenes[0]["location_code"] == "loc_police_station"
    assert proposal.locations[0]["display_name"] == "Police Station"


def test_shots_before_any_scene_use_the_default_main_stage_scene() -> None:
    proposal = _analyze("SHOT 1: Opening\nSHOT 2: Next\n")
    assert len(proposal.scenes) == 1
    assert proposal.scenes[0]["title"] == "Scene 1"
    assert proposal.scenes[0]["summary"] == "Auto-detected opening scene"
    assert proposal.scenes[0]["location_code"] == "loc_main_stage"
    assert {location["code_name"] for location in proposal.locations} == {"loc_main_stage"}
    assert all(shot["location_code"] == "loc_main_stage" for shot in proposal.shots)


def test_default_scene_index_skips_an_index_used_by_a_later_explicit_scene() -> None:
    proposal = _analyze("SHOT 1: Before any scene\nSCENE 1: Later\nSHOT 2: After\n")
    assert [s["scene_index"] for s in proposal.scenes] == [1, 2]
    assert proposal.shots[0]["scene_index"] == 1
    assert proposal.shots[1]["scene_index"] == 2
    assert any("Duplicate SCENE 1 renumbered to SCENE 2" in w for w in proposal.warnings)


def test_duplicate_scene_numbers_are_renumbered_after_the_highest_index() -> None:
    proposal = _analyze("SCENE 1: A\nSHOT 1: a\nSCENE 5: B\nSHOT 2: b\nSCENE 1: C\nSHOT 3: c\n")
    assert [s["scene_index"] for s in proposal.scenes] == [1, 5, 6]
    assert [shot["scene_index"] for shot in proposal.shots] == [1, 5, 6]
    assert proposal.warnings == ["Duplicate SCENE 1 renumbered to SCENE 6."]


def test_default_boundary_placeholders_and_defaults_on_a_bare_shot() -> None:
    shot = _analyze("SCENE 1: Roof\nSHOT 1: Hero waits\n").shots[0]
    assert shot["action"] == "Hero waits"
    assert shot["story_beat"] == "Hero waits"
    assert shot["action_start"] == "in position"
    assert shot["action_end"] == "completes motion"
    assert shot["dialogue"] == ""
    assert shot["subject_codes"] == []
    assert shot["shot_size"] == "medium_shot"
    assert shot["camera_motion"] == "static"
    assert shot["duration_seconds"] == DEFAULT_SHOT_DURATION_SECONDS


def test_key_value_lines_set_shot_fields_in_english_and_vietnamese() -> None:
    proposal = _analyze(
        "SCENE 1: Roof\n"
        "SHOT 1: English keys\n"
        "- Camera: Slow Push-In\n"
        "- Shot_Size: Close_Up\n"
        "- Composition: Centered\n"
        "- Action: Hero draws a weapon\n"
        "- Action_Start: hand on holster\n"
        "- Action_End: weapon raised\n"
        "- Dialogue: Freeze!\n"
        "- Duration: 3.5s\n"
        "SHOT 2: Vietnamese keys\n"
        "- Chuyển động máy: Pan trái\n"
        "- Cỡ cảnh: Toàn cảnh\n"
        "- Bố cục: Đối xứng\n"
        "- Hành động: Thám tử bước ra\n"
        "- Bắt đầu: đứng yên\n"
        "- Kết thúc: quay lưng\n"
        "- Thoại: Mọi người đứng yên!\n"
        "- Thời lượng: 7\n"
    )
    first, second = proposal.shots
    assert first["camera_motion"] == "slow push-in"
    assert first["shot_size"] == "close_up"
    assert first["composition"] == "Centered"
    assert first["action"] == "Hero draws a weapon"
    assert (first["action_start"], first["action_end"]) == ("hand on holster", "weapon raised")
    assert first["dialogue"] == "Freeze!"
    assert first["duration_seconds"] == 3.5
    assert second["camera_motion"] == "pan trái"
    assert second["shot_size"] == "toàn cảnh"
    assert second["composition"] == "Đối xứng"
    assert second["action"] == "Thám tử bước ra"
    assert (second["action_start"], second["action_end"]) == ("đứng yên", "quay lưng")
    assert second["dialogue"] == "Mọi người đứng yên!"
    assert second["duration_seconds"] == 7.0


def test_bold_markdown_key_value_lines_are_accepted() -> None:
    shot = _analyze("SHOT 1: x\n- **Action**: Runs\n* **Dialogue:** Hello there\n").shots[0]
    assert shot["action"] == "Runs"
    assert shot["dialogue"] == "Hello there"


def test_dialogue_value_keeps_inner_colons() -> None:
    shot = _analyze("SHOT 1: x\n- Dialogue: Note: do not move\n").shots[0]
    assert shot["dialogue"] == "Note: do not move"


def test_characters_are_split_deduplicated_and_registered_once() -> None:
    proposal = _analyze(
        "SCENE 1: Office\n"
        "SHOT 1: a\n- Characters: Conan Edogawa, Ran Mouri,  , conan edogawa\n"
        "SHOT 2: b\n- Nhân vật: Ran Mouri\n- Subject: Kogoro\n"
    )
    first, second = proposal.shots
    assert first["subject_codes"] == ["char_conan_edogawa", "char_ran_mouri"]
    assert second["subject_codes"] == ["char_ran_mouri", "char_kogoro"]
    assert [c["code_name"] for c in proposal.characters] == [
        "char_conan_edogawa",
        "char_ran_mouri",
        "char_kogoro",
    ]
    assert proposal.characters[0]["display_name"] == "Conan Edogawa"


def test_character_names_whose_slugs_collide_get_distinct_codes() -> None:
    proposal = _analyze("SHOT 1: x\n- Character: Mr. X, Mr X\n")
    assert proposal.shots[0]["subject_codes"] == ["char_mr_x", "char_mr_x_2"]
    assert len(proposal.characters) == 2


def test_shot_location_key_overrides_the_scene_location() -> None:
    proposal = _analyze("SCENE 1: Roof\nSHOT 1: a\n- Location: Basement\nSHOT 2: b\n")
    assert proposal.shots[0]["location_code"] == "loc_basement"
    assert proposal.shots[1]["location_code"] == "loc_roof"
    assert {location["code_name"] for location in proposal.locations} == {"loc_roof", "loc_basement"}


def test_key_value_lines_before_any_shot_or_with_unknown_keys_are_ignored() -> None:
    proposal = _analyze(
        "SCENE 1: Roof\n- Action: orphan line\nSHOT 1: a\n- Mood: tense\n- Weather: rain\nplain note\n"
    )
    assert proposal.shots[0]["action"] == "a"
    assert proposal.warnings == []


def test_unparseable_duration_keeps_the_default() -> None:
    shot = _analyze("SHOT 1: x\n- Duration: soon\n").shots[0]
    assert shot["duration_seconds"] == DEFAULT_SHOT_DURATION_SECONDS


def test_non_positive_duration_is_replaced_with_a_warning() -> None:
    proposal = _analyze("SHOT 1: x\n- Duration: 0\n")
    assert proposal.shots[0]["duration_seconds"] == DEFAULT_SHOT_DURATION_SECONDS
    assert proposal.warnings == ["SHOT 1: non-positive Duration replaced by 5s."]


def test_oversized_duration_is_clamped_with_a_warning() -> None:
    proposal = _analyze("SHOT 1: x\n- Duration: 99999\n")
    assert proposal.shots[0]["duration_seconds"] == MAX_SHOT_DURATION_SECONDS
    assert proposal.warnings == ["SHOT 1: Duration 99999s clamped to 600s."]


def test_negative_duration_text_is_read_as_its_magnitude() -> None:
    # The duration regex has no sign: "-3" yields 3, never a negative number.
    shot = _analyze("SHOT 1: x\n- Duration: -3\n").shots[0]
    assert shot["duration_seconds"] == 3.0


def test_prose_without_shot_tags_becomes_one_shot_per_paragraph() -> None:
    proposal = _analyze("The detective enters.\nHe looks around.\n\n\n   \nA shadow moves.\n")
    assert len(proposal.scenes) == 1
    assert [s["action"] for s in proposal.shots] == [
        "The detective enters.\nHe looks around.",
        "A shadow moves.",
    ]
    assert [s["sequence_index"] for s in proposal.shots] == [1, 2]
    assert proposal.shots[0]["action_start"] == "neutral pose"
    assert proposal.shots[0]["action_end"] == "pose completed"
    assert proposal.shots[0]["title"] == "Shot 1"
    assert len(proposal.shots[0]["story_beat"]) <= 120


def test_prose_story_beat_is_truncated_to_120_characters() -> None:
    proposal = _analyze("x" * 500)
    assert proposal.shots[0]["story_beat"] == "x" * 120
    assert proposal.shots[0]["action"] == "x" * 500


@pytest.mark.parametrize("text", ["", "   \n\n  \t\n"])
def test_blank_script_yields_a_default_scene_and_no_shots(text: str) -> None:
    proposal = _analyze(text)
    assert len(proposal.scenes) == 1
    assert proposal.shots == []
    assert proposal.characters == []


def test_scene_header_only_script_falls_back_to_a_prose_shot_from_the_header_line() -> None:
    # Characterisation of current behaviour: with no SHOT tag at all the whole raw text,
    # including the SCENE header line, is split into paragraph shots.
    proposal = _analyze("SCENE 1: Roof\n")
    assert len(proposal.scenes) == 1
    assert [shot["action"] for shot in proposal.shots] == ["SCENE 1: Roof"]


def test_crlf_and_unicode_text_are_parsed() -> None:
    proposal = _analyze("CẢNH 1: Quán cà phê\r\nSHOT 1: Thám tử 🕵️ bước vào\r\n- Thoại: Xin chào ☕\r\n")
    assert proposal.scenes[0]["title"] == "Quán cà phê"
    assert proposal.shots[0]["title"] == "Thám tử 🕵️ bước vào"
    assert proposal.shots[0]["dialogue"] == "Xin chào ☕"


def test_scene_number_out_of_range_is_rejected() -> None:
    with pytest.raises(ScriptParseError, match="out of range"):
        _analyze(f"SCENE {MAX_SCENE_INDEX + 1}: Too far\n")
    with pytest.raises(ScriptParseError, match="out of range"):
        _analyze("SCENE " + "9" * 5000 + ": Huge\n")
    assert _analyze(f"SCENE {MAX_SCENE_INDEX}: Edge\nSHOT 1: x\n").scenes[0]["scene_index"] == MAX_SCENE_INDEX


def test_oversized_script_is_rejected() -> None:
    with pytest.raises(ScriptParseError, match="exceeds"):
        _analyze("a" * (MAX_SCRIPT_CHARS + 1))


def test_overlong_line_is_truncated_with_a_warning() -> None:
    proposal = _analyze("SHOT 1: " + "y" * (MAX_SCRIPT_LINE_CHARS + 50) + "\n")
    assert proposal.warnings == [f"Line 1 exceeds {MAX_SCRIPT_LINE_CHARS} characters and was truncated for analysis."]
    assert len(proposal.shots[0]["title"]) == MAX_SCRIPT_LINE_CHARS - len("SHOT 1: ")


def test_analysis_is_deterministic_and_reports_a_diff_against_the_original() -> None:
    text = "SCENE 1: Roof\nSHOT 1: Hero waits\n- Camera: Pan\n"
    first, second = _analyze(text), _analyze(text)
    assert first == second
    assert first.style["code_name"] == "style_global"
    assert "original_script.md" in first.diff_summary
    assert "SHOT 1 [loc_roof] (pan): Hero waits" in first.diff_summary
    assert ScriptAnalyzerService.analyze_script("x", default_style="Noir").style["display_name"] == "Noir"


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        ("- Action: Runs", ("Action", "Runs")),
        ("* **Action**: Runs", ("Action", "Runs")),
        ("**Action:** Runs", ("Action", "Runs")),
        ("Action:Runs", ("Action", "Runs")),
        ("no separator here", None),
        ("Action:", None),
        (": value", None),
        ("Camera: http://example.com", ("Camera", "http://example.com")),
        ("key123: value", None),
        ("", None),
    ],
)
def test_parse_kv_line(line: str, expected: tuple[str, str] | None) -> None:
    assert _parse_kv_line(line) == expected


def test_slugify_edge_cases() -> None:
    assert _slugify("char", "") == "char_default"
    assert _slugify("char", "!!!") == "char_default"
    assert _slugify("loc", "Đường Lê Lợi") == "loc_duong_le_loi"
    assert _slugify("loc", "A" * 100) == "loc_" + "a" * 24


def test_code_registry_is_case_and_whitespace_insensitive_and_disambiguates() -> None:
    registry = _CodeRegistry("char")
    assert registry.code_for("Ran  Mouri") == ("char_ran_mouri", True)
    assert registry.code_for("ran mouri") == ("char_ran_mouri", False)
    assert registry.code_for("Ran-Mouri") == ("char_ran_mouri_2", True)
    assert registry.reserve("Main Stage", "loc_main_stage") == "loc_main_stage"
    assert registry.reserve("main stage", "other") == "loc_main_stage"
