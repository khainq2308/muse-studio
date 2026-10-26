"""Scene-block scripts: lock sections plus "CẢNH N (0:00–0:10): Title" blocks without SHOT lines."""
from __future__ import annotations

from muse_orchestrator.services.script_parser import ScriptAnalyzerService

SCRIPT = """[STYLE LOCK]:

Anime trinh thám 2D điện ảnh Nhật Bản, nét viền sạch, cel-shading, 16:9 widescreen.

[CHAR LOCK]:

CONAN_EDOGAWA: Cậu bé 7 tuổi, kính gọng đen lớn, nơ đỏ, áo khoác xanh navy.
KOGORO_MORI: Thám tử trung niên cao gầy, vest xám nhạt.
RAN_MORI: Thiếu nữ 17 tuổi, hoodie hồng phấn.
KENJI_YAMADA: Quản gia 55 tuổi, gile đen.
DAIKI: Chủ biệt thự khoảng 60 tuổi, vest đen.

[SET LOCK]:

BIET_THU_EXTERIOR: Biệt thự Tây phương hai tầng bằng đá xám, mái đen dốc, tháp đồng hồ.
PHONG_KHACH_MAIN: Phòng khách tầng một, sàn gỗ, lò sưởi bên phải.

[VIDEO SUFFIX]:

Anime 2D điện ảnh sắc nét, camera chỉ thực hiện chuyển động được mô tả.

[NEGATIVE]:

Sai giải phẫu, thừa thiếu ngón tay, live-action, watermark.

CẢNH 1 (0:00–0:10): Biệt thự giữa cơn bão

Bối cảnh: BIET_THU_EXTERIOR, đêm mưa lớn; xe của gia đình Mori vừa dừng trước cổng.

Voice (tiếng Việt): Đêm ấy, một cơn bão bất ngờ đưa gia đình Mori đến trú chân.

Khung đầu: Toàn cảnh biệt thự đá xám sau cổng sắt.

Khung cuối: Conan, Ran và Mori cầm ô bước lên bậc thềm.

Diễn biến: 0–3s tia chớp soi rõ biệt thự; 7–10s ba người tiến đến cửa chính.

Prompt ảnh khung đầu: Anime 2D wide establishing shot of a gothic stone manor in heavy rain.

Prompt video: Lightning reveals the manor; camera slowly dollies toward the entrance as Conan, Ran and Mori approach.

Audio: Mưa xối xả, gió rít qua thông.

Negative prompt: Không đổi kiến trúc biệt thự, không thêm người hoặc xe.

CẢNH 2 (0:10–0:24): Người quản gia mở cửa

Bối cảnh: PHONG_KHACH_MAIN, cả nhóm vừa vào nhà.

Khung đầu: Kenji cúi chào Mori.

Khung cuối: Conan nhìn đồng hồ.

Prompt ảnh khung đầu: Medium-wide 2D anime shot of Kenji bowing to the visitors.

Prompt video: Kenji bows; Mori wipes rain from his suit while Conan looks at the clock.
"""


def _analyze():
    return ScriptAnalyzerService.analyze_script(SCRIPT)


def test_lock_sections_become_the_story_bible() -> None:
    proposal = _analyze()
    assert proposal.warnings == []
    chars = {c["code_name"]: c for c in proposal.characters}
    assert list(chars) == [
        "char_conan_edogawa", "char_kogoro_mori", "char_ran_mori", "char_kenji_yamada", "char_daiki",
    ]
    assert chars["char_kogoro_mori"]["display_name"] == "Kogoro Mori"
    assert chars["char_conan_edogawa"]["immutable_traits"].startswith("Cậu bé 7 tuổi")
    assert chars["char_conan_edogawa"]["mutable_attributes"] == {"current_outfit": ""}
    locs = {loc["code_name"]: loc for loc in proposal.locations}
    # Only the SET LOCK entries: scene titles do not become locations.
    assert list(locs) == ["loc_biet_thu_exterior", "loc_phong_khach_main"]
    assert locs["loc_biet_thu_exterior"]["display_name"] == "Biệt thự Tây phương hai tầng bằng đá xám"
    assert "tháp đồng hồ" in locs["loc_biet_thu_exterior"]["immutable_traits"]
    style = proposal.style
    assert style["display_name"] == "Anime trinh thám 2D điện ảnh Nhật Bản"
    assert style["immutable_traits"].startswith("nét viền sạch")
    assert style["immutable_traits"].endswith("camera chỉ thực hiện chuyển động được mô tả.")
    assert style["mutable_attributes"]["negative_constraints"] == [
        "Sai giải phẫu", "thừa thiếu ngón tay", "live-action", "watermark.",
    ]
    assert style["mutable_attributes"]["forbidden_terms"] == []


def test_each_scene_block_becomes_one_shot_with_its_fields() -> None:
    proposal = _analyze()
    assert [(s["scene_index"], s["title"]) for s in proposal.scenes] == [
        (1, "Biệt thự giữa cơn bão"), (2, "Người quản gia mở cửa"),
    ]
    first, second = proposal.shots
    assert first["title"] == "Biệt thự giữa cơn bão"
    assert first["duration_seconds"] == 10.0
    assert second["duration_seconds"] == 14.0
    assert first["location_code"] == "loc_biet_thu_exterior"
    assert proposal.scenes[0]["location_code"] == "loc_biet_thu_exterior"
    assert first["continuity_notes"] == "Setting: đêm mưa lớn; xe của gia đình Mori vừa dừng trước cổng."
    assert first["dialogue"].startswith("Đêm ấy")
    assert first["action_start"] == "Toàn cảnh biệt thự đá xám sau cổng sắt."
    assert first["action_end"] == "Conan, Ran và Mori cầm ô bước lên bậc thềm."
    assert first["story_beat"].startswith("0–3s tia chớp")
    assert first["action"].startswith("Lightning reveals the manor")
    assert first["first_frame_prompt"].startswith("Anime 2D wide establishing shot")
    assert first["composition"] == first["first_frame_prompt"]
    assert first["audio_notes"] == "Mưa xối xả, gió rít qua thông."
    assert first["shot_negative_prompt"] == "Không đổi kiến trúc biệt thự, không thêm người hoặc xe."
    # Camera move and framing come from the prompts, so the linter sees no static/dolly conflict.
    assert first["camera_motion"] == "slow dolly"
    assert first["shot_size"] == "wide_shot"
    assert second["shot_size"] == "medium_wide_shot"
    assert second["camera_motion"] == "static"


def test_characters_are_found_by_their_lock_names() -> None:
    first, second = _analyze().shots
    # "Mori" is shared by KOGORO_MORI and RAN_MORI; Ran is named "Ran", so "Mori" is Kogoro.
    assert first["subject_codes"] == ["char_conan_edogawa", "char_ran_mori", "char_kogoro_mori"]
    assert second["subject_codes"] == ["char_kenji_yamada", "char_kogoro_mori", "char_conan_edogawa"]


def test_explicit_character_line_overrides_name_detection() -> None:
    proposal = ScriptAnalyzerService.analyze_script(
        SCRIPT.replace("Khung đầu: Kenji cúi chào Mori.", "Nhân vật: KENJI_YAMADA, Daiki\nKhung đầu: Kenji cúi chào Mori.")
    )
    assert proposal.shots[1]["subject_codes"] == ["char_kenji_yamada", "char_daiki"]


def test_a_tie_on_a_shared_name_is_reported_not_guessed() -> None:
    script = (
        "[CHAR LOCK]:\nKOGORO_MORI: detective\nRAN_MORI: student\n\n"
        "CẢNH 1 (0:00–0:05): Tie\nPrompt video: Mori waits.\n"
    )
    proposal = ScriptAnalyzerService.analyze_script(script)
    assert proposal.shots[0]["subject_codes"] == []
    assert proposal.warnings == [
        "SHOT 1: 'Mori' may name several characters; add a 'Nhân vật:' line to choose."
    ]


def test_header_location_is_created_only_when_a_shot_inherits_it() -> None:
    proposal = ScriptAnalyzerService.analyze_script(
        "SCENE 1: Biệt thự giữa cơn bão\nSHOT 1: a\n- Location: Roof\n"
        "SCENE 2: Basement\nSHOT 2: b\n"
    )
    assert {loc["code_name"] for loc in proposal.locations} == {"loc_roof", "loc_basement"}
    assert proposal.scenes[0]["location_code"] == "loc_roof"
    assert proposal.shots[1]["location_code"] == "loc_basement"
