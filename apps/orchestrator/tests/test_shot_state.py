"""Shot state, prop timeline and DNA prompt mappings (docs/CHARACTER_DNA_SPEC.md step 1B, 13.2–13.3)."""
from __future__ import annotations

import itertools

import pytest
from pydantic import ValidationError

from muse_orchestrator.services import character_prompt
from muse_orchestrator.services.character_dna import CharacterDnaV2, approve
from muse_orchestrator.services.prop_states import (
    SceneInput,
    ShotPropsInput,
    SignatureDefault,
    build_timeline,
    prop_state_text,
    shot_prop_states,
)
from muse_orchestrator.services.shot_state import (
    REGIONS,
    CameraView,
    Placement,
    PropState,
    SceneEntryState,
    ShotState,
    ShotStateError,
    check_shot_state,
    default_intent,
    derived_regions,
    effective_state,
    face_view,
    legacy_orientation,
    lint_shot_state,
    merged_direction,
    named_regions,
    remap_reference_tags,
    view_sentence,
)
from tests.test_character_dna import _spec_example as _conan_example

L, R = "character_left", "character_right"
NAMES = {"char_conan_edogawa": "Conan Edogawa", "char_kenji_yamada": "Kenji Yamada", "char_ran_mori": "Ran Mori"}
CONAN = "char_conan_edogawa"


def view(angle: str, side: str | None = None) -> CameraView:
    return CameraView(angle=angle, visible_side=side)


# --- face view (8.4 table) ---------------------------------------------------------------------

@pytest.mark.parametrize(
    ("angle", "side", "turn", "expected"),
    [
        ("front", None, "forward", ("front", None)),
        ("front", None, "toward_character_left", ("three_quarter", R)),
        ("front", None, "toward_character_right", ("three_quarter", L)),
        ("three_quarter", L, "forward", ("three_quarter", L)),
        ("three_quarter", L, "toward_character_left", ("front", None)),
        ("three_quarter", L, "toward_character_right", ("profile", L)),
        ("profile", R, "forward", ("profile", R)),
        ("profile", R, "toward_character_right", ("three_quarter", R)),
        ("profile", R, "toward_character_left", ("none", None)),
        ("back", None, "forward", ("none", None)),
        ("back", None, "toward_character_left", ("none", None)),
        ("back", None, "toward_character_right", ("none", None)),
        ("back", None, "over_shoulder_left", ("profile", L)),
        ("back", None, "over_shoulder_right", ("profile", R)),
        ("unknown", None, "forward", ("unknown", None)),
        ("front", None, "unknown", ("unknown", None)),
    ],
)
def test_face_view_follows_the_table(angle: str, side: str | None, turn: str, expected: tuple) -> None:
    fv = face_view(view(angle, side), turn)
    assert (fv.view, fv.side) == expected


def test_camera_view_needs_a_side_only_for_three_quarter_and_profile() -> None:
    with pytest.raises(ValidationError):
        CameraView(angle="profile")
    with pytest.raises(ValidationError):
        CameraView(angle="front", visible_side=L)
    assert CameraView(angle="back", visible_side="none").angle == "back"


# --- regions -----------------------------------------------------------------------------------

def test_size_defaults_and_named_regions() -> None:
    assert derived_regions("wide", "", "", None, None) == ["full_body"]
    assert derived_regions("medium", "", "", None, None) == ["face", "hair_front", "upper_body"]
    assert derived_regions("extreme_close_up", "close on Conan's eyes", "", None, None) == ["face_eyes"]
    assert derived_regions("extreme_close_up", "the clock face", "", None, None) == ["face"]
    assert "left_wrist" in derived_regions("medium", "", "Conan raises his left wrist", None, None)
    assert {"left_wrist", "right_wrist"} <= set(derived_regions("medium", "", "he checks his watch", None, None))
    assert {"left_hand", "right_hand"} <= set(named_regions("she holds the teacup"))
    assert named_regions("Kenji watches the door") == set()


def test_back_view_plans_the_back_of_the_hair_and_no_face() -> None:
    back = derived_regions("close_up", "", "", view("back"), "forward")
    assert "hair_back" in back and not {"face", "face_eyes", "face_mouth", "hair_front"} & set(back)
    over = derived_regions("close_up", "", "", view("back"), "over_shoulder_left")
    assert "face" in over and "hair_back" in over
    assert "hair_side" in derived_regions("medium", "", "", view("profile", L), "forward")


def test_a_planned_face_with_no_face_view_is_rejected() -> None:
    state = ShotState.model_validate({"characters": {CONAN: {
        "camera_view": {"angle": "back"}, "head_turn": "forward", "clip_regions": ["face", "hair_back"]}}})
    with pytest.raises(ShotStateError, match="face region"):
        check_shot_state(state, cast=[CONAN], camera_angle="eye_level", reference_asset_ids=[], outfit_ids={CONAN: None})


# --- intent defaults (6.4) ---------------------------------------------------------------------

@pytest.mark.parametrize(
    ("size", "cast", "action", "dialogue", "composition", "expected"),
    [
        ("extreme_wide", 0, "", False, "", "environment_establishing"),
        ("wide", 4, "they stand", False, "", "environment_establishing"),
        ("wide", 1, "Conan runs to the door", False, "", "action_wide"),
        ("medium", 3, "", False, "", "character_group"),
        ("two_shot", 2, "", True, "", "dialogue"),
        ("close_up", 1, "", True, "", "close_up"),
        ("extreme_close_up", 0, "", False, "the teacup on the saucer", "prop_insert"),
        ("extreme_close_up", 1, "", False, "his eyes", "action_wide"),
        ("medium", 1, "", True, "", "dialogue"),
    ],
)
def test_intent_defaults(size: str, cast: int, action: str, dialogue: bool, composition: str, expected: str) -> None:
    assert default_intent(size, cast, action, dialogue, composition, ["teacup"]) == expected


# --- legacy adapter (14.4) ---------------------------------------------------------------------

def test_legacy_direction_maps_only_proven_meanings() -> None:
    o = legacy_orientation("screen-right, looks screen-left")
    assert (o.screen_position, o.eyeline_direction, o.movement_direction) == ("screen_right", "screen_left", "unknown")
    o = legacy_orientation("looks left, walks right")
    assert (o.screen_position, o.eyeline_direction, o.movement_direction) == ("unknown", "screen_left", "screen_right")
    o = legacy_orientation("screen-left, looks at KENJI", list(NAMES.items()))
    assert (o.screen_position, o.eyeline_target) == ("screen_left", "char_kenji_yamada")
    o = legacy_orientation("screen-right, away")
    assert o.view_hint and o.eyeline_direction == "unknown"
    for text in ("center, looks at the camera", "nhìn vào ống kính"):
        o = legacy_orientation(text, list(NAMES.items()))
        assert (o.eyeline_direction, o.eyeline_target) == ("camera", None), text
    o = legacy_orientation("returns to the left side, removes left glove")
    assert (o.eyeline_direction, o.movement_direction) == ("unknown", "unknown")
    assert legacy_orientation("holds the cup in her right hand").screen_position == "unknown"


def test_an_operator_eyeline_never_takes_a_legacy_target() -> None:
    stored = ShotState.model_validate({"characters": {CONAN: {"eyeline": {"direction": "camera"}}}})
    c = _effective(stored, "CONAN: looks at KENJI").characters[CONAN]
    assert (c.eyeline_direction, c.eyeline_target) == ("camera", None)


def test_the_pov_character_has_only_its_visible_regions_and_no_face() -> None:
    stored = ShotState.model_validate({"pov": {"character": CONAN, "visible_regions": ["right_hand"]}})
    c = _effective(stored, shot_size="close_up").characters[CONAN]
    assert (c.clip_regions, c.opening_regions, c.regions_source, c.face_view.view) == (["right_hand"], ["right_hand"], "pov", "none")


def _effective(stored: ShotState, direction: str = "", **kw):
    args = dict(cast=[CONAN], names=NAMES, shot_size="medium", composition="", action="", action_start="",
                direction=direction, outfit_overrides={}, outfits={}, has_dialogue=False,
                prop_words=[])
    args.update(kw)
    return effective_state(stored, **args)


def test_legacy_conan_screen_right_looks_screen_left() -> None:
    c = _effective(ShotState(), "CONAN: screen-right, looks screen-left").characters[CONAN]
    assert (c.screen_position, c.eyeline_direction, c.movement_direction) == ("screen_right", "screen_left", "unknown")
    assert c.camera_view.angle == "unknown" and c.head_turn == "unknown"
    assert c.sources["screen_position"] == "legacy" and c.sources["camera_view"] == "default"


def test_shot_state_wins_over_the_legacy_direction() -> None:
    stored = ShotState.model_validate({"characters": {CONAN: {"screen_position": "screen_left"}}})
    eff = _effective(stored, "CONAN: screen-right, looks screen-left; KENJI: center")
    c = eff.characters[CONAN]
    assert c.screen_position == "screen_left" and c.sources["screen_position"] == "shot_state"
    merged = merged_direction("CONAN: screen-right, looks screen-left; KENJI: center", stored, eff, NAMES)
    # The subject keeps the text's key ("CONAN") so the side-flip lint still matches across cuts.
    assert merged == "KENJI: center; CONAN: screen-left, looks screen-left"
    assert merged_direction("CONAN: screen-right", ShotState(), _effective(ShotState()), NAMES) == "CONAN: screen-right"


# --- view sentence and lint --------------------------------------------------------------------

def test_one_view_sentence_with_the_characters_own_side() -> None:
    assert view_sentence(view("back"), "over_shoulder_left") == (
        "seen from behind, head turned back over the left shoulder (the character's own left); "
        "the face points toward the left side of the image, the character's left cheek toward the camera"
    )
    # Turning toward one's own left points the face to the right of the image (D46), said in both terms.
    assert view_sentence(view("front"), "toward_character_left").endswith(
        "the face points toward the right side of the image, the character's right cheek toward the camera"
    )
    assert view_sentence(view("back"), "forward") == "seen from behind; the face is not visible"
    assert view_sentence(view("unknown"), "forward") == ""
    assert view_sentence(view("three_quarter", L), "forward").startswith("seen in three-quarter view, the left side")


def test_lint_pov_view_and_outfit() -> None:
    stored = ShotState()
    issues = lint_shot_state(stored, _effective(stored, shot_size="close_up"), camera_angle="pov", shot_size="close_up",
                             composition="", action="", outfit_overrides={}, names=NAMES)
    assert [(i.code, i.severity) for i in issues] == [("POV_SOURCE_MISSING", "blocker"), ("CHARACTER_VIEW_UNSPECIFIED", "warning")]
    stored = ShotState.model_validate({"characters": {CONAN: {"camera_view": {"angle": "front"}, "outfit_id": "episode"}}})
    issues = lint_shot_state(stored, _effective(stored, shot_size="close_up"), camera_angle="eye_level",
                             shot_size="close_up", composition="", action="", outfit_overrides={CONAN: "pajamas"}, names=NAMES)
    assert [i.code for i in issues] == ["OUTFIT_DEFINED_TWICE"]
    # A medium shot with no view words needs no view.
    assert lint_shot_state(ShotState(), _effective(ShotState()), camera_angle="eye_level", shot_size="medium",
                           composition="", action="", outfit_overrides={}, names=NAMES) == []


def test_pov_is_named_or_unnamed_and_only_on_pov_shots() -> None:
    with pytest.raises(ValidationError):
        ShotState.model_validate({"pov": {"character": None}})
    state = ShotState.model_validate({"pov": {"character": "char_kogoro_mori", "visible_regions": ["left_hand"]}})
    with pytest.raises(ShotStateError, match="pov"):
        check_shot_state(state, cast=[], camera_angle="eye_level", reference_asset_ids=[], outfit_ids={})
    check_shot_state(state, cast=[], camera_angle="pov", reference_asset_ids=[], outfit_ids={})


def test_reference_tags_name_the_shots_own_references_and_its_cast() -> None:
    state = ShotState.model_validate({"reference_tags": {"ast_1": "pose", "ast_2": f"character:{CONAN}"}})
    check_shot_state(state, cast=[CONAN], camera_angle="eye_level", reference_asset_ids=["ast_1", "ast_2"], outfit_ids={})
    with pytest.raises(ShotStateError):
        check_shot_state(state, cast=[CONAN], camera_angle="eye_level", reference_asset_ids=["ast_1"], outfit_ids={})
    with pytest.raises(ValidationError):
        ShotState.model_validate({"reference_tags": {"ast_1": "hero"}})
    assert remap_reference_tags({"reference_tags": {"ast_1": "pose", "ast_x": "layout"}}, {"ast_1": "ast_9"}) == {
        "reference_tags": {"ast_9": "pose"}
    }


def test_outfit_ids_exist_only_in_version_2() -> None:
    state = ShotState.model_validate({"characters": {CONAN: {"outfit_id": "episode"}}})
    with pytest.raises(ShotStateError, match="version 1"):
        check_shot_state(state, cast=[CONAN], camera_angle="eye_level", reference_asset_ids=[], outfit_ids={CONAN: None})
    check_shot_state(state, cast=[CONAN], camera_angle="eye_level", reference_asset_ids=[], outfit_ids={CONAN: ["episode"]})


# --- prop states (8.2–8.3) ---------------------------------------------------------------------

def P(**kw) -> PropState:  # noqa: N802
    return PropState.model_validate(kw)


HAND_R = {"body_part": "hand", "side": "right"}
WATCH = SignatureDefault("prop_tranq_watch", CONAN, Placement(body_part="wrist", side="left"))


def test_prop_states_need_their_fields() -> None:
    with pytest.raises(ValidationError):
        P(state="in_hand", holder=CONAN)
    with pytest.raises(ValidationError):
        P(state="carried", holder=CONAN, placement={"body_part": "hand", "side": "left"})
    with pytest.raises(ValidationError):
        ShotState.model_validate({"props": {"teacup": {"state": "destroyed"}}})


def test_teacup_handed_from_kenji_to_ran_carries_into_the_next_scene() -> None:
    kenji, ran = "char_kenji_yamada", "char_ran_mori"
    t = build_timeline([
        SceneInput("scn_1", None, [
            ShotPropsInput("s1", {"prop_teacup#1": P(state="in_hand", holder=kenji, placement=HAND_R, owner=kenji)}),
            ShotPropsInput("s2", {"prop_teacup#1": P(state="handed_to", holder=kenji, target_character=ran)}),
        ]),
        SceneInput("scn_2", SceneEntryState(link="continues_previous"), [ShotPropsInput("s3", {})]),
    ])
    start = t.shots["s3"].start["prop_teacup#1"]
    assert start is not None and start.state == "in_hand" and start.holder == ran
    assert t.shots["s3"].owners["prop_teacup#1"] == kenji
    assert not t.errors and not t.issues.get("s3")


def test_new_sequence_without_the_teacup_leaves_it_unknown() -> None:
    t = build_timeline([
        SceneInput("scn_1", None, [ShotPropsInput("s1", {"prop_teacup#1": P(state="in_hand", holder="x", placement=HAND_R)})]),
        SceneInput("scn_2", SceneEntryState(link="new_sequence"), [ShotPropsInput("s2", {}, ["prop_teacup"])]),
    ])
    assert t.shots["s2"].start["prop_teacup#1"] is None
    assert [i.code for i in t.issues["s2"]] == ["PROP_LOCATION_UNKNOWN"]


def test_story_start_places_signature_props_and_a_destroyed_watch_stays_destroyed() -> None:
    t = build_timeline([
        SceneInput("scn_1", None, [ShotPropsInput("s1", {})]),
        SceneInput("scn_3", None, [ShotPropsInput("s2", {"prop_tranq_watch#1": P(state="destroyed")})]),
        SceneInput("scn_4", SceneEntryState(link="new_sequence"), [ShotPropsInput("s3", {})]),
    ], [WATCH])
    assert t.scene_links["scn_1"] == ("story_start", "default")
    first = t.shots["s1"].start["prop_tranq_watch#1"]
    assert first is not None and (first.state, first.holder, first.placement.side) == ("worn", CONAN, "left")
    assert t.shots["s3"].start["prop_tranq_watch#1"].state == "destroyed"
    assert shot_prop_states(t.shots["s3"], opening=True) == {}


def test_an_entry_state_that_puts_a_destroyed_watch_back_is_prop_destroyed() -> None:
    t = build_timeline([
        SceneInput("scn_1", None, [ShotPropsInput("s1", {"prop_tranq_watch#1": P(state="destroyed")})]),
        SceneInput("scn_2", SceneEntryState(link="new_sequence", props={
            "prop_tranq_watch#1": P(state="worn", holder=CONAN, placement={"body_part": "wrist", "side": "left"})}),
            [ShotPropsInput("s2", {})]),
    ], [WATCH])
    assert [(i.code, i.severity) for i in t.issues["s2"]] == [("PROP_DESTROYED", "blocker")]


def test_a_destroyed_instance_used_in_a_shot_is_refused_and_kept_out_of_prompts() -> None:
    worn = P(state="worn", holder=CONAN, placement={"body_part": "wrist", "side": "left"})
    t = build_timeline([SceneInput("scn_1", None, [
        ShotPropsInput("s1", {"prop_tranq_watch#1": P(state="destroyed")}),
        ShotPropsInput("s2", {"prop_tranq_watch#1": worn}),
    ])], [WATCH])
    assert [(i.code, i.severity) for i in t.issues["s2"]] == [("PROP_DESTROYED", "blocker")]
    assert shot_prop_states(t.shots["s2"], opening=True) == {}
    assert shot_prop_states(t.shots["s2"], opening=False) == {}


def test_an_owner_is_set_once() -> None:
    t = build_timeline([SceneInput("scn_1", None, [
        ShotPropsInput("s1", {"prop_teacup#1": P(state="on_surface", surface="desk")}),
        ShotPropsInput("s2", {"prop_teacup#1": P(state="on_surface", surface="desk", owner="char_ran_mori")}),
    ])])
    assert t.errors == ["'prop_teacup#1' was created without an owner; an owner is set once, when the instance is created"]


def test_prop_people_are_characters_and_a_replacement_is_a_later_instance() -> None:
    from muse_orchestrator.services.shot_state import check_props
    with pytest.raises(ShotStateError, match="not a Story Bible character"):
        check_props({"prop_teacup#1": P(state="in_hand", holder="char_x", placement=HAND_R)}, [CONAN])
    with pytest.raises(ShotStateError, match="later instance"):
        check_props({"prop_tranq_watch#1": P(state="destroyed", replaces="prop_tranq_watch#2")}, None)


def test_a_replacement_names_a_destroyed_instance() -> None:
    worn = {"state": "worn", "holder": CONAN, "placement": {"body_part": "wrist", "side": "left"}}
    t = build_timeline([SceneInput("scn_1", None, [
        ShotPropsInput("s1", {"prop_tranq_watch#1": P(state="destroyed")}),
        ShotPropsInput("s2", {"prop_tranq_watch#2": P(**worn, replaces="prop_tranq_watch#1")}),
    ])], [WATCH])
    assert not t.errors
    assert t.shots["s2"].owners["prop_tranq_watch#2"] == CONAN
    bad = build_timeline([SceneInput("scn_1", None, [
        ShotPropsInput("s1", {"prop_tranq_watch#2": P(**worn, replaces="prop_tranq_watch#1")}),
    ])], [WATCH])
    assert bad.errors and "not a destroyed instance" in bad.errors[0]


def test_a_handed_over_signature_prop_is_not_re_anchored_on_new_sequence() -> None:
    t = build_timeline([
        SceneInput("scn_1", None, [ShotPropsInput("s1", {"prop_tranq_watch#1": P(
            state="handed_to", holder=CONAN, target_character="char_ran_mori")})]),
        SceneInput("scn_2", SceneEntryState(link="new_sequence"), [ShotPropsInput("s2", {})]),
        SceneInput("scn_3", SceneEntryState(link="new_sequence"), [ShotPropsInput("s3", {})]),
    ], [WATCH])
    assert t.shots["s2"].start["prop_tranq_watch#1"] is None
    assert t.shots["s3"].start["prop_tranq_watch#1"] is None


def test_a_signature_prop_held_by_its_owner_is_re_anchored_on_new_sequence() -> None:
    t = build_timeline([
        SceneInput("scn_1", None, [ShotPropsInput("s1", {})]),
        SceneInput("scn_2", SceneEntryState(link="new_sequence"), [ShotPropsInput("s2", {})]),
    ], [WATCH])
    assert t.shots["s2"].start["prop_tranq_watch#1"].state == "worn"


def test_dropped_with_unknown_surface_warns_when_shown_later() -> None:
    t = build_timeline([SceneInput("scn_1", None, [
        ShotPropsInput("s1", {"prop_sliding_bolt#1": P(state="dropped", surface="unknown")}),
        ShotPropsInput("s2", {}),
        ShotPropsInput("s3", {}, ["prop_sliding_bolt"]),
    ])])
    assert "s2" not in t.issues
    assert [i.code for i in t.issues["s3"]] == ["PROP_LOCATION_UNKNOWN"]


def test_a_state_crossing_a_default_scene_link_is_unconfirmed() -> None:
    scenes = [
        SceneInput("scn_1", None, [ShotPropsInput("s1", {"prop_teacup#1": P(state="on_surface", surface="the desk")})]),
        SceneInput("scn_2", None, [ShotPropsInput("s2", {})]),
    ]
    assert [i.code for i in build_timeline(scenes).issues["s2"]] == ["PROP_STATE_ACROSS_SCENE_UNCONFIRMED"]
    scenes[1] = SceneInput("scn_2", SceneEntryState(link="continues_previous"), [ShotPropsInput("s2", {})])
    assert "s2" not in build_timeline(scenes).issues
    # A signature prop at its default anchor crosses every scene without a warning.
    assert not build_timeline([SceneInput("a", None, [ShotPropsInput("s1", {})]),
                               SceneInput("b", None, [ShotPropsInput("s2", {})])], [WATCH]).issues


def test_the_first_scene_link_is_story_start() -> None:
    t = build_timeline([SceneInput("scn_1", SceneEntryState(link="new_sequence"), [])])
    assert t.errors and "story_start" in t.errors[0]
    t = build_timeline([SceneInput("a", None, []), SceneInput("b", SceneEntryState(link="story_start"), [])])
    assert t.errors


def test_opening_frame_takes_the_state_before_an_event() -> None:
    t = build_timeline([SceneInput("scn_1", None, [
        ShotPropsInput("s1", {"prop_teacup#1": P(state="in_hand", holder="char_yuka", placement=HAND_R)}),
        ShotPropsInput("s2", {"prop_teacup#1": P(state="dropped", holder="char_yuka", surface="the floor")}),
    ])])
    assert shot_prop_states(t.shots["s2"], opening=True)["prop_teacup#1"].state == "in_hand"
    assert shot_prop_states(t.shots["s2"], opening=False)["prop_teacup#1"].state == "dropped"
    assert prop_state_text(P(state="in_hand", holder="char_yuka", placement=HAND_R), {"char_yuka": "Yuka"}) == (
        "held in Yuka's right hand (Yuka's own right)"
    )


# --- DNA prompt mappings (8.4–8.5) ---------------------------------------------------------------

def _approved_conan() -> CharacterDnaV2:
    profile = CharacterDnaV2.model_validate(_conan_example())
    return approve(profile, [p for p, r in profile.provenance.items() if r.status == "proposed"], now="2026-10-30T00:00:00Z")


SIZES = ("wide", "medium", "close_up", "extreme_close_up")
VIEWS = [view("front"), view("three_quarter", L), view("profile", R), view("back"), view("unknown")]
TURNS = ("forward", "toward_character_left", "over_shoulder_left", "unknown")


def test_every_region_view_turn_and_size_compiles_one_view_sentence_and_no_personality() -> None:
    profile = _approved_conan()
    for size, cam, turn, region in itertools.product(SIZES, VIEWS, TURNS, (None, *REGIONS)):
        regions = None if region is None else [region]
        if regions and region.startswith("face") and face_view(cam, turn).view == "none":
            continue  # rejected on write (test_a_planned_face_with_no_face_view_is_rejected)
        stored = ShotState.model_validate({"characters": {CONAN: {
            "camera_view": cam.model_dump(), "head_turn": turn, **({"clip_regions": regions} if regions else {})}}})
        c = _effective(stored, shot_size=size).characters[CONAN]
        for build in (character_prompt.first_frame_block, character_prompt.full_shot_block):
            text = build("Conan Edogawa", profile, c, cast=[CONAN], props=[], words=400).text
            assert text.count("seen ") <= 1, text
            assert ("seen " in text) == (cam.angle != "unknown"), text
            assert "analytical" not in text and "quietly cocky" not in text
            planned = c.opening_regions if build is character_prompt.first_frame_block else c.clip_regions
            face_planned = "face" in planned
            if c.face_view.view == "none":
                assert "small round child face" not in text, text
            elif face_planned:
                assert "small round child face" in text, text


def test_back_view_uses_the_back_hair_and_no_face_fields() -> None:
    profile = _approved_conan()
    stored = ShotState.model_validate({"characters": {CONAN: {"camera_view": {"angle": "back"}, "head_turn": "forward"}}})
    c = _effective(stored, shot_size="close_up").characters[CONAN]
    text = character_prompt.first_frame_block("Conan Edogawa", profile, c, cast=[CONAN], props=[], words=400).text
    assert "seen from behind" in text and "black" in text and "blue eyes" not in text


def test_full_body_names_height_relations_to_cast_in_frame_only() -> None:
    profile = _approved_conan()
    c = _effective(ShotState(), shot_size="wide", cast=[CONAN, "char_ran_mori"]).characters[CONAN]
    with_ran = character_prompt.full_shot_block("Conan", profile, c, cast=[CONAN, "char_ran_mori"], props=[], words=400).text
    alone = character_prompt.full_shot_block("Conan", profile, c, cast=[CONAN], props=[], words=400).text
    assert "top of head at her lower chest" in with_ran and "lower chest" not in alone


def test_budget_keeps_whole_parts_by_priority() -> None:
    block = character_prompt._fit([("a", "one two three"), ("b", "four five"), ("c", "six")], 4)
    assert block.text == "one two three; six" and block.omitted == ["b"]
    budget = character_prompt.budget_for({"default": {"character_words": 50, "total_words": 90}, "m": {"character_words": 20, "total_words": 30}}, "m")
    assert budget == character_prompt.PromptBudget(20, 30)
    assert character_prompt.per_character(character_prompt.PromptBudget(60, 90), 3) == 30


def test_video_locks_carry_identity_appearance_and_state() -> None:
    profile = _approved_conan()
    c = _effective(ShotState()).characters[CONAN]
    text = character_prompt.video_locks("Conan", profile, c, held_props=["held in Conan's right hand"],
                                        signature_props=["silver wristwatch on the left wrist"], facts="glasses fogged",
                                        words=200).text
    assert text.startswith("Conan — identity: ") and "appearance: " in text and "state: held in Conan's right hand" in text
    assert "navy blazer" in text and "glasses fogged" in text


def test_a_profile_drives_prompts_only_when_ready() -> None:
    profile = _approved_conan()
    attributes = {"dna": profile.model_dump(mode="json")}
    # Readiness needs the reference sheets of step 1C and the rules of step 1D, which this one lacks.
    assert character_prompt.profile_for_prompts(attributes) is None
    assert character_prompt.profile_for_prompts({"dna": {"face": "x"}}) is None


# --- outfit inheritance (8.2, D47) --------------------------------------------------------------

RAN = "char_ran_mori"
ACTIVE = {CONAN: "episode", RAN: "hoodie"}


def _outfits(t, shot: str) -> dict:
    return t.shots[shot].outfits


def test_story_start_takes_the_declared_outfit_else_the_active_one() -> None:
    t = build_timeline([SceneInput("scn_1", SceneEntryState(link="story_start", outfits={RAN: "uniform"}),
                                   [ShotPropsInput("s1", {})])], active_outfits=ACTIVE)
    assert _outfits(t, "s1") == {CONAN: ("episode", "active"), RAN: ("uniform", "scene_entry")}
    assert t.scene_outfits["scn_1"] == {CONAN: "episode", RAN: "uniform"}


def test_continues_previous_and_new_sequence_inherit_a_declared_change() -> None:
    for link in ("continues_previous", "new_sequence"):
        t = build_timeline([
            SceneInput("scn_1", None, [ShotPropsInput("s1", {}, outfits={RAN: "uniform"}), ShotPropsInput("s2", {})]),
            SceneInput("scn_2", SceneEntryState(link=link), [ShotPropsInput("s3", {})]),
        ], active_outfits=ACTIVE)
        assert _outfits(t, "s1")[RAN] == ("hoodie", "active")       # the shot's own change applies from it on
        assert _outfits(t, "s2")[RAN] == ("uniform", "carried")
        assert _outfits(t, "s3")[RAN] == ("uniform", "carried"), link  # never back to the active outfit


def test_an_entry_state_change_holds_in_later_scenes() -> None:
    t = build_timeline([
        SceneInput("scn_1", None, [ShotPropsInput("s1", {})]),
        SceneInput("scn_2", SceneEntryState(link="new_sequence", outfits={RAN: "pajamas"}), [ShotPropsInput("s2", {})]),
        SceneInput("scn_3", None, [ShotPropsInput("s3", {})]),
    ], active_outfits=ACTIVE)
    assert _outfits(t, "s2")[RAN] == ("pajamas", "scene_entry")
    assert _outfits(t, "s3")[RAN] == ("pajamas", "carried")
    assert _outfits(t, "s3")[CONAN] == ("episode", "active")


def test_a_character_without_a_known_outfit_stays_unknown() -> None:
    t = build_timeline([SceneInput("scn_1", None, [ShotPropsInput("s1", {})])], active_outfits={})
    c = _effective(ShotState(), outfits=_outfits(t, "s1")).characters[CONAN]
    assert (c.outfit_id, c.outfit_source) == (None, "none")
    own = ShotState.model_validate({"characters": {CONAN: {"outfit_id": "pajamas"}}})
    c = _effective(own, outfits={CONAN: ("episode", "active")}).characters[CONAN]
    assert (c.outfit_id, c.outfit_source) == ("pajamas", "shot_state")
