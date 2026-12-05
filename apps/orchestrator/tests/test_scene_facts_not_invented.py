"""The script parser must not invent scene facts (time of day, lighting, location traits).

Regression for a live defect: every ``SCENE`` header used to get ``rainy night`` / ``cinematic
rim light`` / `` key environment for <title>``, so each imported project was rendered as a rainy
night. New imports now leave those fields empty; locations that already hold the old invented
values must keep compiling to the byte-identical prompt and hash (ADR-010 compatibility).
"""
from __future__ import annotations

import pytest
from httpx import AsyncClient

from muse_orchestrator.services.prompt_compiler import (
    LocationLock,
    PromptCompiler,
    StyleBibleLock,
    INTERIOR_NEGATIVE,
    INTERIOR_WEATHER_RULE,
    location_is_interior,
)
from muse_orchestrator.services.script_parser import ScriptAnalyzerService
from tests.test_m2_pipeline import client  # noqa: F401 - pytest fixture
from tests.test_prompt_compiler import make_shot

INVENTED = ("rainy night", "rim light", "key environment for")

SNOW_SCRIPT = """
SCENE 1: Snow forest
SHOT 1: Fox runs
- Action: A red fox runs through fresh snow
"""

# Captured from the compiler BEFORE the empty-field rendering change (see ADR-010 compat).
LEGACY_PROMPT = (
    "Style: 2D anime, cinematic. Subjects: Environment. "
    "Environment: Snow forest, rainy night. Anchors:  key environment for Snow forest. "
    "Camera: medium, eye level, static. balanced framing. "
    "Action: Character remains at the table "
    "Continuity: inherit lighting and screen direction from scene "
    "Technical: 4.0s, 16:9."
)
LEGACY_HASH = "ef2b2fe3fe30912b5f128334fdcaabb64db9f96c6d44a64cb391a5be9f391dda"


def _compile(location: LocationLock):
    return PromptCompiler.compile_and_lint(
        shot=make_shot(location_id=location.location_id),
        style=StyleBibleLock(medium="2D anime", art_direction="cinematic", color_palette="moody"),
        characters={},
        locations={location.location_id: location},
        available_assets=set(),
        previous_shot=None,
    )


def test_parser_leaves_scene_and_location_facts_empty() -> None:
    proposal = ScriptAnalyzerService.analyze_script(SNOW_SCRIPT)
    scene = proposal.scenes[0]
    location = proposal.locations[0]
    assert scene["time_of_day"] == ""
    assert scene["lighting_mood"] == ""
    assert location["immutable_traits"] == ""
    assert location["mutable_attributes"] == {"time_of_day": "", "lighting_rule": ""}


def test_parser_does_not_invent_facts_for_location_lines_or_default_scene() -> None:
    explicit = ScriptAnalyzerService.analyze_script(
        "SCENE 1: Lab\nSHOT 1: Look\n- Location: Rooftop\n"
    )
    prose = ScriptAnalyzerService.analyze_script("A fox runs through the snow.")
    for proposal in (explicit, prose):
        for scene in proposal.scenes:
            assert scene["time_of_day"] == "" and scene["lighting_mood"] == ""
        for location in proposal.locations:
            assert location["immutable_traits"] == ""
            assert location["mutable_attributes"] == {"time_of_day": "", "lighting_rule": ""}


def test_legacy_location_values_compile_byte_identically() -> None:
    result = _compile(
        LocationLock(
            "loc_snow_forest",
            "Snow forest",
            spatial_anchors=" key environment for Snow forest",
            lighting_rule="cinematic rim light",
            time_of_day="rainy night",
        )
    )
    assert result.prompt_final == LEGACY_PROMPT
    assert result.prompt_hash == LEGACY_HASH
    assert result.legacy_prompt_hash == LEGACY_HASH
    assert result.lint_issues == []


def test_empty_location_fields_render_without_artefacts() -> None:
    empty = _compile(LocationLock("loc_snow_forest", "Snow forest", "", "", ""))
    assert "Environment: Snow forest. Camera:" in empty.prompt_final
    assert "Anchors" not in empty.prompt_final
    assert ", ." not in empty.prompt_final
    assert empty.lint_issues == []

    only_anchors = _compile(LocationLock("loc_snow_forest", "Snow forest", "pine trees", "", "  "))
    assert "Environment: Snow forest. Anchors: pine trees. Camera:" in only_anchors.prompt_final

    only_time = _compile(LocationLock("loc_snow_forest", "Snow forest", "", "", "dawn"))
    assert "Environment: Snow forest, dawn. Camera:" in only_time.prompt_final


def test_freshly_parsed_scene_compiles_without_invented_lighting() -> None:
    proposal = ScriptAnalyzerService.analyze_script(SNOW_SCRIPT)
    row = proposal.locations[0]
    attrs = row["mutable_attributes"]
    result = _compile(
        LocationLock(
            row["code_name"],
            row["display_name"],
            spatial_anchors=row["immutable_traits"],
            lighting_rule=str(attrs.get("lighting_rule", "natural lighting")),
            time_of_day=str(attrs.get("time_of_day", "day")),
        )
    )
    assert "Snow forest" in result.prompt_final
    for text in INVENTED:
        assert text not in result.prompt_final
    assert result.lint_issues == []


async def test_imported_project_prompt_has_no_invented_scene_facts(client: AsyncClient) -> None:  # noqa: F811
    pid = (await client.post("/api/v1/projects", json={"name": "Snow"})).json()["id"]
    imp = await client.post(
        f"/api/v1/projects/{pid}/scripts/import",
        json={"raw_content": SNOW_SCRIPT, "source_format": "museflow", "auto_apply_proposal": True},
    )
    assert imp.status_code == 201

    shots = (await client.get(f"/api/v1/projects/{pid}/shots")).json()
    assert len(shots) == 1
    prompt = shots[0]["prompt_final"]
    assert "Environment: Snow forest." in prompt
    for text in INVENTED:
        assert text not in prompt
    assert shots[0]["generation_state"] != "blocked_reference"

    bible = (await client.get(f"/api/v1/projects/{pid}/story-bible")).json()
    location = next(b for b in bible if b["entry_type"] == "location")
    assert location["immutable_traits"] == ""
    assert location["mutable_attributes"] == {"time_of_day": "", "lighting_rule": ""}


async def test_story_bible_accepts_empty_location_fields(client: AsyncClient) -> None:  # noqa: F811
    pid = (await client.post("/api/v1/projects", json={"name": "Bible"})).json()["id"]
    res = await client.post(
        f"/api/v1/projects/{pid}/story-bible",
        json={
            "entry_type": "location",
            "code_name": "loc_empty",
            "display_name": "Empty place",
            "immutable_traits": "",
            "mutable_attributes": {"time_of_day": "", "lighting_rule": ""},
        },
    )
    assert res.status_code == 201


@pytest.mark.parametrize("script", ["SCENE 1: A\nSHOT 1: x\n", "SHOT 1: x\n"])
def test_parser_scene_facts_never_contain_invented_phrases(script: str) -> None:
    proposal = ScriptAnalyzerService.analyze_script(script)
    blob = repr((proposal.scenes, proposal.locations))
    for text in INVENTED:
        assert text not in blob


def test_indoor_locations_keep_the_storm_outside_the_windows() -> None:
    indoor = _compile(LocationLock("loc_room", "Main living room", "fireplace on the right", "", "night",
                                   interior=True))
    assert INTERIOR_WEATHER_RULE in indoor.prompt_final
    assert INTERIOR_NEGATIVE in indoor.negative_prompt
    outdoor = _compile(LocationLock("loc_room", "Manor exterior", "iron gate", "", "night"))
    assert INTERIOR_WEATHER_RULE not in outdoor.prompt_final
    assert INTERIOR_NEGATIVE not in outdoor.negative_prompt


@pytest.mark.parametrize(
    ("name", "anchors", "space", "expected"),
    [
        ("Moonlight Manor exterior", "gothic iron gate in front", None, False),
        ("Main living room", "wooden floor", None, True),
        ("Second-floor hallway", "", None, True),
        ("Closed-room library", "", None, True),
        ("Old pier", "a small study desk on the boardwalk", None, True),
        ("Main living room", "", "exterior", False),
        ("Garden", "", "interior", True),
        ("Snow forest", "", None, False),
        # A ticket office on an open platform does not make the platform a room (2026-12-05 real run).
        ("Small-town rail platform at night", "ticket office window with a warm lit counter on the LEFT", None, False),
        ("Rooftop terrace", "a small kitchen hatch in the back wall", None, False),
    ],
)
def test_interior_is_set_explicitly_or_inferred(name, anchors, space, expected) -> None:
    assert location_is_interior(name, anchors, space) is expected
