"""MuseFlow Script v2 through the API: import, Story Bible, compiled prompts and validation errors."""
from __future__ import annotations

from httpx import AsyncClient

from muse_orchestrator.services.script_v2 import V2_EXAMPLE
from tests.test_m2_pipeline import client  # noqa: F401 - pytest fixture

EXAMPLE = V2_EXAMPLE


async def _project(client: AsyncClient) -> str:  # noqa: F811
    response = await client.post("/api/v1/projects", json={"name": "v2", "aspect_ratio": "16:9", "fps": 24})
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _import(client: AsyncClient, pid: str, text: str):  # noqa: F811
    return await client.post(
        f"/api/v1/projects/{pid}/scripts/import", json={"raw_content": text, "auto_apply_proposal": True}
    )


async def test_v2_import_builds_bible_and_compiles_v2_prompts(client: AsyncClient) -> None:  # noqa: F811
    pid = await _project(client)
    response = await _import(client, pid, EXAMPLE)
    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["detected_characters"], body["detected_locations"], body["generated_shots"]) == (4, 1, 2)
    assert body["warnings"] == []

    bible = {e["code_name"]: e for e in (await client.get(f"/api/v1/projects/{pid}/story-bible")).json()}
    assert bible["prop_teacup"]["entry_type"] == "prop"
    assert bible["char_yuka_kobayashi"]["mutable_attributes"]["voice"].startswith("young woman")
    assert bible["style_global"]["mutable_attributes"]["audio_in_video"] is True

    clock, stairs = (await client.get(f"/api/v1/projects/{pid}/shots")).json()
    assert clock["lint_report"] == []
    # Mori, Ran and Conan have their backs to the camera ("away") with no camera_view set (spec 14.4).
    assert [(i["code"], i["severity"]) for i in stairs["lint_report"]] == [("CHARACTER_VIEW_UNSPECIFIED", "warning")]
    assert "Kogoro Mori, Ran Mori, Conan Edogawa" in stairs["lint_report"][0]["message"]
    assert clock["negative_prompt"].endswith(", wrong clock time")
    assert 'Narrator (calm adult male narrator, low warm voice, Vietnamese) says in Vietnamese, chậm' in clock["prompt_final"]
    assert "Sound: three deep clock chimes, rain on the windows." in clock["prompt_final"]
    assert "Subjects: Environment." in clock["prompt_final"]

    prompt = stairs["prompt_final"]
    assert "Kogoro Mori (tall lean middle-aged detective" in prompt
    assert "wearing light gray suit still damp from the rain)" in prompt
    assert "Props: teacup (white porcelain teacup with a thin gold rim)." in prompt
    assert "Camera: medium_wide, low, slow pan right." in prompt
    assert ('at 2.5s Yuka Kobayashi (young woman, soft and anxious, Vietnamese) says in Vietnamese, '
            'hoảng hốt, nhanh (on screen, lip-synced): "Chú Daiki…!"') in prompt
    # The words stay sound: a quoted line was burned in as a subtitle on the 2026-12-11 run.
    assert "the spoken words are sound only: no subtitle, caption or speech text of them appears" in prompt
    assert stairs["camera_angle"] == "low"
    assert stairs["prop_codes"] == ["prop_teacup"]
    assert stairs["dialogue_lines"][0]["speaker"] == "char_yuka_kobayashi"
    assert stairs["outfit_overrides"] == {"char_kogoro_mori": "light gray suit still damp from the rain"}
    assert stairs["audio_notes"].endswith("music: tense strings rise")


async def test_audio_section_is_left_out_when_audio_in_video_is_off(client: AsyncClient) -> None:  # noqa: F811
    pid = await _project(client)
    text = EXAMPLE.replace("Âm thanh trong video: có", "Âm thanh trong video: không")
    assert (await _import(client, pid, text)).status_code == 201
    for shot in (await client.get(f"/api/v1/projects/{pid}/shots")).json():
        assert "Audio:" not in shot["prompt_final"]
        assert shot["dialogue"]  # still kept for subtitles


async def test_v2_validation_errors_are_returned_with_lines(client: AsyncClient) -> None:  # noqa: F811
    pid = await _project(client)
    response = await _import(client, pid, EXAMPLE.replace("Cỡ cảnh: close-up", "Cỡ cảnh: giant"))
    assert response.status_code == 422
    body = response.json()
    assert body["category"] == "script_validation"
    [issue] = [i for i in body["detail"]["issues"] if i["level"] == "error"]
    assert issue["code"] == "V2_BAD_VOCAB" and issue["shot"] == "1.1" and issue["line"] > 0
    assert (await client.get(f"/api/v1/projects/{pid}/shots")).json() == []


async def test_frame_mismatch_with_the_project_is_a_warning(client: AsyncClient) -> None:  # noqa: F811
    response = await client.post("/api/v1/projects", json={"name": "vertical", "aspect_ratio": "9:16", "fps": 30})
    pid = response.json()["id"]
    body = (await _import(client, pid, EXAMPLE)).json()
    assert any("V2_FRAME_MISMATCH" in warning for warning in body["warnings"])


async def test_shot_cast_and_v2_notes_are_editable(client: AsyncClient) -> None:  # noqa: F811
    pid = await _project(client)
    await _import(client, pid, EXAMPLE)
    stairs = (await client.get(f"/api/v1/projects/{pid}/shots")).json()[1]
    response = await client.patch(
        f"/api/v1/projects/{pid}/shots/{stairs['id']}",
        json={"subject_codes": ["char_yuka_kobayashi"], "shot_negative_prompt": "no rain inside",
              "audio_notes": "silence"},
    )
    assert response.status_code == 200, response.text
    updated = (await client.get(f"/api/v1/projects/{pid}/shots")).json()[1]
    assert updated["subject_codes"] == ["char_yuka_kobayashi"]
    assert "Kogoro Mori" not in updated["prompt_final"].split("Audio:")[0]
    assert updated["negative_prompt"].endswith(", no rain inside")
    assert "Sound: silence." in updated["prompt_final"]
    unknown = await client.patch(
        f"/api/v1/projects/{pid}/shots/{stairs['id']}", json={"subject_codes": ["char_nobody"]}
    )
    assert unknown.status_code == 200
    lint = (await client.get(f"/api/v1/projects/{pid}/shots")).json()[1]["lint_report"]
    assert any(issue["code"] == "UNKNOWN_CHARACTER" for issue in lint)


async def test_validate_endpoint_checks_without_saving(client: AsyncClient) -> None:  # noqa: F811
    pid = await _project(client)
    ok = (await client.post(f"/api/v1/projects/{pid}/scripts/validate", json={"raw_content": EXAMPLE})).json()
    assert (ok["format"], ok["valid"], ok["issues"], ok["detected_shots"]) == ("museflow_v2", True, [], 2)
    bad = (await client.post(
        f"/api/v1/projects/{pid}/scripts/validate",
        json={"raw_content": EXAMPLE.replace("Cỡ cảnh: close-up", "Cỡ cảnh: giant")},
    )).json()
    assert bad["valid"] is False
    assert [(i["code"], i["shot"]) for i in bad["issues"]] == [("V2_BAD_VOCAB", "1.1")]
    legacy = (await client.post(
        f"/api/v1/projects/{pid}/scripts/validate", json={"raw_content": "SHOT 1: x\n- Duration: 0\n"}
    )).json()
    assert legacy["format"] == "museflow_v1" and legacy["valid"] is True
    assert legacy["issues"][0]["code"] == "ANALYZER_WARNING"
    assert (await client.get(f"/api/v1/projects/{pid}/script-revisions")).json() == []
    assert (await client.get(f"/api/v1/projects/{pid}/shots")).json() == []


async def test_dialogue_lines_can_be_replaced_through_the_shot_patch(client: AsyncClient) -> None:  # noqa: F811
    pid = await _project(client)
    assert (await _import(client, pid, EXAMPLE)).status_code == 201
    _clock, stairs = (await client.get(f"/api/v1/projects/{pid}/shots")).json()
    url = f"/api/v1/projects/{pid}/shots/{stairs['id']}"

    patched = await client.patch(url, json={"dialogue_lines": [
        {"speaker": "char_kogoro_mori", "at": 0.5, "text": " Có chuyện gì vậy? ", "delivery": "loud"},
        {"speaker": "NARRATOR", "at": 3, "text": "Tiếng hét vang lên."},
    ]})
    assert patched.status_code == 200, patched.text
    shot = next(s for s in (await client.get(f"/api/v1/projects/{pid}/shots")).json() if s["id"] == stairs["id"])
    assert shot["dialogue_lines"] == [
        {"speaker": "char_kogoro_mori", "at": 0.5, "text": "Có chuyện gì vậy?", "delivery": "loud", "off_screen": False},
        {"speaker": "NARRATOR", "at": 3.0, "text": "Tiếng hét vang lên.", "delivery": "", "off_screen": True},
    ]
    assert ('at 0.5s Kogoro Mori (middle-aged man, loud and overconfident, Vietnamese) says in Vietnamese, '
            'loud (on screen, lip-synced): "Có chuyện gì vậy?"') in shot["prompt_final"]
    assert "Narrator" in shot["prompt_final"] and "voice-over, no lip sync" in shot["prompt_final"]

    for bad in ([{"speaker": " ", "text": "x"}], [{"speaker": "NARRATOR", "text": "x", "at": -1}],
                [{"speaker": "NARRATOR", "text": "x", "who": "y"}], [{"speaker": "NARRATOR", "text": "x"}] * 13):
        assert (await client.patch(url, json={"dialogue_lines": bad})).status_code == 422

    cleared = await client.patch(url, json={"dialogue_lines": []})
    assert cleared.status_code == 200
    shot = next(s for s in (await client.get(f"/api/v1/projects/{pid}/shots")).json() if s["id"] == stairs["id"])
    assert shot["dialogue_lines"] == [] and "says in" not in shot["prompt_final"]
