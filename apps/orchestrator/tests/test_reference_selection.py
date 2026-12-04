"""Reference selection by request type, intent and budget (docs/CHARACTER_DNA_SPEC.md 6.3–6.6, 13.2, 13.3)."""
from __future__ import annotations

from muse_orchestrator.services.reference_selection import (
    EXCEED,
    FILL,
    MAX_STILL,
    MAX_VIDEO,
    CastMember,
    budget_issues,
    importance,
    select_check,
    select_still,
    select_video,
)

CONAN = CastMember("char_conan", 7, "conan_face", "face_sheet", acts=True)
RAN = CastMember("char_ran", 3, "ran_turn", "turnaround", speaks=True)
KOGORO = CastMember("char_kogoro", 4, "kogoro_turn", "turnaround", acts=True)
YUKA = CastMember("char_yuka", 1, "yuka_turn", "turnaround")


def _still(intent: str, cast=(CONAN,), operator=(), tags=None, **kw):
    args = dict(style="style", master="master", location="loc", prop_sheets=["watch_sheet"], group=None)
    args.update(kw)
    return select_still(intent=intent, operator=list(operator), tags=tags or {}, cast=list(cast), **args)


def test_library_establishing_shot_with_four_characters() -> None:
    s = _still("environment_establishing", cast=(YUKA, RAN, CONAN, KOGORO))
    assert s.asset_ids == ["style", "master", "conan_face", "kogoro_turn"]
    assert [x.slot_class for x in s.slots] == ["style", "scene_master", "character", "character"]
    assert s.coverage["char_ran"]["reference"] == "text_only" and s.coverage["char_ran"]["reason"] == "budget"
    with_group = _still("environment_establishing", cast=(YUKA, RAN, CONAN, KOGORO), group="group",
                        group_members=["char_ran", "char_yuka"])
    assert with_group.asset_ids == ["style", "master", "group", "conan_face"]
    assert with_group.coverage["char_ran"]["reference"] == "group_reference"


def test_close_up_of_conan_with_style_and_master() -> None:
    s = _still("close_up")
    assert s.asset_ids == ["style", "conan_face", "watch_sheet", "master"]


def test_a_pose_image_on_a_close_up_comes_right_after_the_style_image() -> None:
    s = _still("close_up", operator=["pose_img"])
    assert s.asset_ids == ["style", "pose_img", "conan_face", "watch_sheet"]
    assert s.slots[1].reason == "operator image (pose)" and s.warning is None


def test_operator_images_over_the_still_cap_send_nothing() -> None:
    s = _still("close_up", operator=["o1", "o2", "o3", "o4"])
    assert s.error == EXCEED and s.asset_ids == ["style"]  # refused: the caller sends nothing
    s = _still("close_up", operator=["o1", "o2", "o3"])
    assert s.error is None and s.warning == FILL and s.asset_ids == ["style", "o1", "o2", "o3"]
    assert s.coverage["char_conan"] == {"reference": "text_only", "reason": "budget", "planned": "in_frame"}


def test_role_tags_cover_their_slot() -> None:
    s = _still("close_up", operator=["lay", "who"], tags={"lay": "layout", "who": "character:char_conan"})
    assert s.asset_ids == ["style", "lay", "who", "watch_sheet"]  # no master, no second Conan image
    assert s.coverage["char_conan"]["reference"] == "full_reference"


def test_order_follows_the_intent() -> None:
    cast = (RAN, KOGORO, CONAN)
    assert _still("character_group", cast=cast).asset_ids == ["style", "conan_face", "kogoro_turn", "ran_turn"]
    assert _still("action_wide", cast=cast).asset_ids == ["style", "conan_face", "kogoro_turn", "master"]
    assert _still("dialogue", cast=cast).asset_ids == ["style", "ran_turn", "master", "conan_face"]
    assert _still("prop_insert", cast=cast).asset_ids == ["style", "watch_sheet", "master", "conan_face"]
    # No scene master: the location sheet takes the set slot.
    assert _still("prop_insert", cast=(), master=None).asset_ids == ["style", "watch_sheet", "loc"]


def test_caps_are_never_exceeded_and_text_only_is_never_a_match() -> None:
    for intent in ("environment_establishing", "character_group", "action_wide", "dialogue", "close_up", "prop_insert"):
        s = _still(intent, cast=(YUKA, RAN, CONAN, KOGORO))
        assert len(s.asset_ids) <= MAX_STILL and len(set(s.asset_ids)) == len(s.asset_ids)
        for code, cov in s.coverage.items():
            ident = {"char_conan": "conan_face", "char_ran": "ran_turn", "char_kogoro": "kogoro_turn", "char_yuka": "yuka_turn"}[code]
            assert (cov["reference"] == "full_reference") == (ident in s.asset_ids)


def test_video_takes_tagged_and_untagged_operator_images_only() -> None:
    s = select_video(intent="dialogue", first_frame="frame", operator=["a", "b", "c", "d"], tags={}, cast=[CONAN], prop_sheets=[])
    assert s.error == EXCEED and s.asset_ids == []
    s = select_video(intent="dialogue", first_frame="frame", operator=["a", "b", "c", "d"],
                     tags={"c": "pose", "d": "layout"}, cast=[CONAN, RAN], prop_sheets=[])
    assert s.error is None and s.asset_ids == ["a", "b", "conan_face"]
    s = select_video(intent="prop_insert", first_frame="frame", operator=["frame"], tags={}, cast=[CONAN], prop_sheets=["watch_sheet"])
    assert s.asset_ids == ["watch_sheet", "conan_face"] and len(s.asset_ids) <= MAX_VIDEO


def test_a_check_sends_the_master_only_for_one_character() -> None:
    assert select_check(cast=[CONAN], master="master", location="loc", set_checked=True).asset_ids == ["conan_face", "master"]
    assert select_check(cast=[CONAN, RAN], master="master", location="loc", set_checked=True).asset_ids == ["conan_face", "ran_turn"]
    assert select_check(cast=[CONAN], master=None, location="loc", set_checked=True).asset_ids == ["conan_face", "loc"]
    assert select_check(cast=[CONAN], master="master", location="loc", set_checked=False).asset_ids == ["conan_face"]


def test_importance_scores() -> None:
    words = {"char_conan": ["conan"], "char_ran": ["ran"]}
    args = dict(cast=["char_conan", "char_ran"], cast_words=words, shot_size="close_up")
    conan, acts = importance("char_conan", ["conan"], action="Conan raises his watch", composition="Conan left, Ran right",
                             speakers=[], face_planned=True, holds_key_prop=True, **args)
    assert (conan, acts) == (3 + 2 + 1 + 1, True)
    ran, _ = importance("char_ran", ["ran"], action="Conan raises his watch", composition="Conan left, Ran blurred at the edge",
                        speakers=["char_ran"], face_planned=False, holds_key_prop=False, **args)
    assert ran == 2 - 2


def test_budget_issues_are_scoped_to_the_still_image_and_the_video() -> None:
    def codes(**kw):
        return {(code, field.rsplit(".", 1)[1]) for code, _sev, _msg, field in budget_issues(**kw)}

    # Style + four images: the still image is over its cap; the video (four untagged) too.
    assert codes(style="s", operator=["a", "b", "c", "d"], tags={}) == {(EXCEED, "still"), (EXCEED, "video")}
    # Retagging two as pose brings the video to two: only the still image stays over (spec 13.3).
    assert codes(style="s", operator=["a", "b", "c", "d"], tags={"c": "pose", "d": "pose"}) == {(EXCEED, "still")}
    assert codes(style="s", operator=["a", "b", "c"], tags={}) == {(FILL, "still"), (FILL, "video")}
    assert codes(style=None, operator=["a", "b", "c", "d"], tags={}) == {(FILL, "still"), (EXCEED, "video")}
    # The style image attached again by the operator is counted once.
    assert codes(style="s", operator=["s", "a", "b"], tags={}) == set()
    assert budget_issues(style=None, operator=["a"], tags={}) == []
