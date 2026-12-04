"""The identity group of a frame check (docs/CHARACTER_DNA_SPEC.md 9.2–9.4, 13.2 Presence and QC statuses)."""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import select

from muse_orchestrator.application.frame_qc_service import FrameQcService
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import StoryBibleEntry
from muse_orchestrator.services import character_rules as cr
from muse_orchestrator.services.character_dna import CharacterDnaV2
from muse_orchestrator.services.character_references import derived_reference_ids, remap_profile_assets
from muse_orchestrator.services import rule_check as rc
from muse_orchestrator.services.frame_qc import apply_identity
from tests.test_character_rules import CONAN, _with_rules
from tests.test_reference_images import FakeChat, _bible_reference, _setup, _shot_with_frame, _shots, env  # noqa: F401

RAN = "char_ran_mori"


def _conan(rules=None, **kw) -> rc.Person:
    profile = _with_rules()
    applied = rules if rules is not None else [cr.apply_rule(r, cr.RuleScope(outfit_id="episode")) for r in profile.rules]
    args = dict(code=CONAN, name="Conan Edogawa", who=rc.who(profile, "Conan Edogawa"), in_cast=True, profile=profile,
                rules=applied, planned=["face", "hair_front", "upper_body"], coverage="full_reference")
    args.update(kw)
    return rc.Person(**args)


SEEN = {"name": "Conan Edogawa", "present": True,
        "regions_seen": ["face", "hair_front", "upper_body", "left_wrist", "right_wrist"],
        "hair_color": "black", "hair_style": "spiky", "eye_color": "blue", "face": "round child face",
        "top": "white shirt with a red bow tie", "outer_layer": "navy blazer",
        "props": {"glasses": "on his face", "watch": "left wrist"}}


def _judge(people, *descriptions: list[dict[str, Any]], mismatched=frozenset(), composition: str = "") -> rc.IdentityResult:
    plan = rc.plan(people, composition, "")
    assert plan is not None
    # The text comparison answers every pair: a match unless listed in ``mismatched``.
    compared = {(p["call"], p["code"], p["rule_id"]): "fail" if (p["call"], p["code"], p["rule_id"]) in mismatched else "pass"
                for p in rc.text_pairs(plan, list(descriptions))}
    return rc.judge(plan, list(descriptions), compared, frame_asset_id="ast_f", model_id="muse-chat")


def _status(result: rc.IdentityResult, rule_id: str) -> dict[str, Any]:
    return next(r for r in result.rules if r["rule_id"] == rule_id)


# --- stage A prompt ----------------------------------------------------------------------------------

def test_the_description_prompt_names_people_by_age_and_sex_and_never_a_checked_value() -> None:
    prompt = rc.describe_prompt([_conan()], allow_extras=False)
    assert "Conan Edogawa: male, looks about 7 years old" in prompt
    assert "hair_color" in prompt and "outer_layer" in prompt and "object_2 (wristwatch)" in prompt
    # Prop ids never reach the prompt; the reply's neutral keys come back as ids.
    assert "watch (" not in prompt.replace("wristwatch (", "")
    reply = json.dumps({"people": [{**SEEN, "props": {"object_1": "face", "object_2": "left wrist"}}]})
    assert rc.parse_description(reply, [_conan()])[0]["props"] == {"glasses": "face", "watch": "left wrist"}
    for value in ("black", "navy", "grey", "silver", "spiky", "blue", "large round"):
        assert value not in prompt.split("Answer ONLY")[0].replace("blueprint", ""), value


def test_a_critical_rule_asks_for_two_descriptions_and_nothing_applicable_skips_the_group() -> None:
    assert rc.plan([_conan()], "", "").calls == 2
    minor_only = [a for a in _conan().rules if isinstance(a, cr.Applied) and a.rule.severity == "minor"]
    assert rc.plan([_conan(rules=minor_only)], "", "").calls == 1
    assert rc.plan([_conan(rules=[("CONAN_WATCH", "the prop is stored")])], "", "") is None


# --- statuses (9.2) ----------------------------------------------------------------------------------

def test_a_matching_frame_passes_and_unseen_regions_are_not_visible() -> None:
    result = _judge([_conan()], [SEEN], [SEEN])
    assert _status(result, "CONAN_HAIR_COLOR")["status"] == "pass"
    assert _status(result, "CONAN_WATCH")["calls"] == ["pass", "pass"]
    # The body is not shown: the scale and shorts rules are not judged, and the scale has no timing note
    # because the shot does not plan the full body.
    assert _status(result, "CONAN_SCALE")["status"] == "not_visible" and _status(result, "CONAN_SCALE")["timing_note"] == ""
    assert _status(result, "CONAN_EPISODE_LOWER")["status"] == "not_visible"
    assert not result.review and result.issues == []


def test_a_planned_region_that_is_not_shown_gets_a_timing_note_not_a_fail() -> None:
    hidden = {**SEEN, "regions_seen": ["face", "hair_front"]}
    result = _judge([_conan(planned=["upper_body", "left_wrist", "right_wrist"])], [hidden], [hidden])
    watch = _status(result, "CONAN_WATCH")
    assert watch["status"] == "not_visible" and "may not have happened yet" in watch["timing_note"]
    assert not result.review


def test_a_watch_on_the_wrong_wrist_or_missing_fails() -> None:
    right = {**SEEN, "props": {**SEEN["props"], "watch": "right wrist"}}
    result = _judge([_conan()], [right], [right])
    assert _status(result, "CONAN_WATCH")["status"] == "fail" and result.review
    # Named by what the rule covers, never by its id.
    assert "Đạo cụ đặc trưng của Conan Edogawa khác DNA — model thấy: right wrist (chưa chắc chắn)." in result.issues
    assert not any("CONAN_WATCH" in i for i in result.issues)
    none = {**SEEN, "props": {**SEEN["props"], "watch": "none"}}
    assert _status(_judge([_conan()], [none], [none]), "CONAN_WATCH")["status"] == "fail"


def test_a_colour_outside_the_vocabulary_fails_and_a_minor_fail_is_only_a_warning() -> None:
    brown = {**SEEN, "hair_color": "dark brown (near-black)", "eye_color": "brown"}
    result = _judge([_conan()], [brown], [brown])
    assert _status(result, "CONAN_HAIR_COLOR")["status"] == "fail" and result.review
    eye = _status(result, "CONAN_EYE_COLOR")
    assert eye["status"] == "fail" and eye["severity"] == "minor"
    assert any(w.startswith("Khuôn mặt của Conan Edogawa hơi khác DNA") for w in result.warnings)
    assert not any("hơi khác" in i for i in result.issues)


def test_two_descriptions_that_disagree_make_a_critical_rule_uncertain_and_need_a_look() -> None:
    other = {**SEEN, "props": {**SEEN["props"], "watch": "right wrist"}}
    result = _judge([_conan()], [SEEN], [other])
    watch = _status(result, "CONAN_WATCH")
    assert watch["status"] == "uncertain" and watch["calls"] == ["pass", "fail"]
    assert result.review and result.needs_a_look == ["đạo cụ đặc trưng của Conan Edogawa"]
    # A major rule uses the first description alone.
    darker = {**SEEN, "hair_color": "dark brown"}
    assert _status(_judge([_conan()], [SEEN], [darker]), "CONAN_HAIR_COLOR")["calls"] == ["pass"]


def test_shapes_go_to_the_text_comparison() -> None:
    plan = rc.plan([_conan()], "", "")
    pairs = rc.text_pairs(plan, [[SEEN], [SEEN]])
    assert {(p["call"], p["rule_id"]) for p in pairs} == {("0", "CONAN_FACE"), ("0", "CONAN_HAIR_STYLE")}
    face = next(p for p in pairs if p["rule_id"] == "CONAN_FACE")
    assert face["seen"] == "round child face" and face["expected"]
    reply = json.dumps({"results": [{"n": i + 1, "match": p["rule_id"] != "CONAN_FACE", "why": "x"} for i, p in enumerate(pairs)]})
    compared = rc.parse_text_compare(reply, pairs)
    assert compared == {("0", CONAN, "CONAN_FACE"): "fail", ("0", CONAN, "CONAN_HAIR_STYLE"): "pass"}
    result = rc.judge(plan, [[SEEN], [SEEN]], compared, frame_asset_id="ast_f", model_id="m")
    assert _status(result, "CONAN_FACE")["status"] == "fail" and _status(result, "CONAN_HAIR_STYLE")["status"] == "pass"


def test_not_applicable_comes_from_the_story_and_is_recorded_with_its_reason() -> None:
    rules = [("CONAN_WATCH", "the prop is stored"), *[a for a in _conan().rules if isinstance(a, cr.Applied)
                                                       and a.rule.rule_id != "CONAN_WATCH"]]
    result = _judge([_conan(rules=rules)], [SEEN], [SEEN])
    watch = _status(result, "CONAN_WATCH")
    assert watch["status"] == "not_applicable" and watch["reason"] == "the prop is stored"


def test_an_unclear_person_makes_the_rules_uncertain() -> None:
    unclear = {**SEEN, "present": "uncertain"}
    result = _judge([_conan()], [unclear], [unclear])
    assert _status(result, "CONAN_HAIR_COLOR")["status"] == "uncertain"
    assert result.presence == [{"code": CONAN, "observed": "unclear", "planned": "in_frame"}]


# --- presence (9.2, 13.2 Presence) -------------------------------------------------------------------

def _ran(in_cast: bool, **kw) -> rc.Person:
    profile = _with_rules()  # Ran stands in with the same rules: only presence and identity matter here
    return rc.Person(code=RAN, name="Ran Mori", who="Ran Mori: female, looks about 17 years old", in_cast=in_cast,
                     profile=profile if not in_cast else None,
                     rules=rc.outside_cast_rules(profile) if not in_cast else (),
                     **kw)


def test_a_cast_member_planned_in_frame_but_absent_is_a_major_issue() -> None:
    result = _judge([_conan(), _ran(True)], [SEEN, {"name": "Ran Mori", "present": False}])
    assert {"code": RAN, "observed": "absent", "planned": "in_frame"} in result.presence
    assert "Không thấy Ran Mori trong khung dù shot có nhân vật này." in result.issues and result.review
    pov = _judge([_conan(), _ran(True, planned_in_frame=False)], [SEEN])
    assert {"code": RAN, "observed": "absent", "planned": "out_of_frame"} in pov.presence and not pov.review


def test_a_known_character_outside_the_cast_is_unexpected_and_its_rules_are_judged() -> None:
    ran_seen = {**SEEN, "name": "Ran Mori", "hair_color": "brown"}
    result = _judge([_conan(), _ran(False)], [SEEN, ran_seen], [SEEN, ran_seen])
    assert result.unexpected == [{"code": "UNEXPECTED_CHARACTER_PRESENT", "character": RAN, "severity": "major"}]
    judged = [r for r in result.rules if r["character"] == RAN]
    assert any(r["rule_id"] == "CONAN_HAIR_COLOR" and r["status"] == "fail" for r in judged)
    # Outside the cast the outfit is unknown: outfit rules do not apply.
    assert next(r for r in judged if r["rule_id"] == "CONAN_EPISODE_OUTERWEAR")["status"] == "not_applicable"
    # Not seen: nothing about Ran is recorded.
    assert not [r for r in _judge([_conan(), _ran(False)], [SEEN], [SEEN]).rules if r["character"] == RAN]


def test_an_unrecognised_person_is_unexpected_unless_extras_are_allowed() -> None:
    stranger = {"name": "unknown", "present": True, "regions_seen": ["full_body"]}
    result = _judge([_conan()], [SEEN, stranger], [SEEN])
    assert result.unexpected == [{"code": "UNEXPECTED_PERSON_PRESENT", "description": "unknown", "severity": "major"}]
    # An unnamed person while a cast member is unclear is most likely that cast member.
    unclear_cast = _judge([_conan(), _ran(True)], [SEEN, stranger, {"name": "Ran Mori", "present": "uncertain"}], [SEEN])
    assert unclear_cast.unexpected == []
    crowd = _judge([_conan()], [SEEN, {**stranger, "name": "extra"}], [SEEN], composition="Conan in a crowd of passers-by")
    assert crowd.unexpected == []


# --- verdict (9.4) -----------------------------------------------------------------------------------

def test_the_identity_group_sets_the_verdict_by_severity() -> None:
    base = {"verdict": "pass", "issues": []}
    assert apply_identity(base, {"review": False, "warnings": ["minor"]}) == {
        **base, "identity": {"review": False, "warnings": ["minor"]}, "warnings": ["minor"], "needs_a_look": []}
    flagged = apply_identity(base, {"review": True, "issues": ["X fails"], "needs_a_look": ["Conan: W"]})
    assert flagged["verdict"] == "review" and flagged["issues"] == ["X fails", "Cần xem lại: Conan: W."]
    failed = apply_identity(base, {"error": "no JSON"})
    assert failed["verdict"] == "review" and "Chưa kiểm tra xong" in failed["issues"][0]


# --- the frame check with the identity group (end to end, fake chat) ----------------------------------

async def install_ready_conan(client, maker, pid: str, cid: str) -> None:
    """Conan's entry gets a ready profile whose sheets are real assets of the project."""
    sheets = [await _bible_reference(client, maker, pid, cid, CONAN) for _ in range(4)]
    attributes = remap_profile_assets({"dna": _with_rules().model_dump(mode="json")},
                                      dict(zip(["ast_canon", "ast_face", "ast_turn", "ast_watch"], sheets)))
    async with maker() as session:
        entry = (await session.execute(select(StoryBibleEntry).where(
            StoryBibleEntry.project_id == pid, StoryBibleEntry.code_name == CONAN))).scalar_one()
        entry.mutable_attributes = {**entry.mutable_attributes, **attributes}
        entry.reference_asset_ids = derived_reference_ids(CharacterDnaV2.model_validate(attributes["dna"]))
        await session.commit()


async def test_the_first_frame_check_adds_the_identity_group_for_a_ready_character(env) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_frame(client, maker, pid, cid)
    await install_ready_conan(client, maker, pid, cid)
    await client.post(f"/api/v1/projects/{pid}/first-frame-qc", json={"connection_id": cid, "shot_ids": [shot["id"]]})

    main = json.dumps({"characters": [{"code": c, "present": True, "matches_reference": True,
                                       "screen_side": "left" if "yuka" in c else "right"} for c in shot["subject_codes"]],
                       "checks": [{"n": n, "ok": True, "seen": "as described"} for n in range(1, 25)], "issues": []})
    others = [{"name": n, "present": True, "regions_seen": ["face"]} for n in ("Yuka Kobayashi", "Kenji Yamada")
              if any(n.split()[0].lower() in c for c in shot["subject_codes"])]
    brown = {**SEEN, "hair_color": "dark brown"}
    describe = json.dumps({"people": [brown, *others]})
    compare = json.dumps({"results": [{"n": 1, "match": True}, {"n": 2, "match": True}]})
    chat = FakeChat([main, describe, describe, compare])
    async with maker() as session:
        service = FrameQcService(StudioRepository(session), provider_factory=lambda _c: chat)
        assert await service.run_batch(pid, [shot["id"]]) == {shot["id"]: "done"}

    # Stage A sees the frame alone: one image, and a prompt without the approved values.
    stage_a = chat.calls[1][0]["content"]
    assert [c["type"] for c in stage_a] == ["text", "image_url"] and "black" not in stage_a[0]["text"].split("Answer")[0]
    assert chat.calls[3][0]["content"].startswith("Compare each pair")
    qc = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])["first_frame_qc"]
    assert qc["verdict"] == "review" and qc["outdated"] is False
    hair = next(r for r in qc["identity"]["rules"] if r["rule_id"] == "CONAN_HAIR_COLOR")
    assert (hair["status"], hair["seen"], hair["unconfirmed"]) == ("fail", "dark brown", True)
    assert next(r for r in qc["identity"]["rules"] if r["rule_id"] == "CONAN_WATCH")["status"] == "pass"
    assert {"code": CONAN, "observed": "present", "planned": "in_frame"} in qc["identity"]["presence"]
    assert any(i.startswith("Tóc của Conan Edogawa khác DNA") for i in qc["issues"])


# --- replies of the live run (docs/evidence/muse2api/2026-10-31-identity-check-pilot) -----------------

def test_a_part_said_unseen_or_uncertain_does_not_make_the_whole_value_so() -> None:
    face = {**SEEN, "face": "child face seen in profile facing left, rounded shape, pointed nose, mouth not_visible"}
    plan = rc.plan([_conan()], "", "")
    assert [p["rule_id"] for p in rc.text_pairs(plan, [[face]]) if p["rule_id"] == "CONAN_FACE"] == ["CONAN_FACE"]
    mouth = {**SEEN, "face": "round child face with large round eyes, small nose, and mouth uncertain"}
    assert [p["rule_id"] for p in rc.text_pairs(plan, [[mouth]]) if p["rule_id"] == "CONAN_FACE"] == ["CONAN_FACE"]
    for whole in ("not_visible", "Not visible (turned away)", "uncertain", "uncertain: too small"):
        result = _judge([_conan()], [{**SEEN, "hair_color": whole}], [SEEN])
        assert _status(result, "CONAN_HAIR_COLOR")["status"] in ("not_visible", "uncertain"), whole


def test_a_prop_place_written_as_a_region_name_is_read() -> None:
    for place, status in (("left_wrist", "pass"), ("right_wrist", "fail"), ("on the left-wrist", "pass")):
        seen = {**SEEN, "props": {**SEEN["props"], "watch": place}}
        assert _status(_judge([_conan()], [seen], [seen]), "CONAN_WATCH")["status"] == status, place


def test_the_frame_comparison_does_not_fail_an_omission() -> None:
    plan = rc.plan([_conan()], "", "")
    prompt = rc.text_compare_prompt(rc.text_pairs(plan, [[SEEN]]))
    assert "does not mention is NOT a mismatch" in prompt
    from muse_orchestrator.services.sheet_check import compare_prompt
    assert "NOT a mismatch" not in compare_prompt([{"expected": "a", "seen": "b"}])


# --- review findings (2026-10-31) --------------------------------------------------------------------

def test_an_unanswered_or_malformed_comparison_is_uncertain_never_a_pass() -> None:
    plan = rc.plan([_conan()], "", "")
    pairs = rc.text_pairs(plan, [[SEEN], [SEEN]])
    for reply in ('{"results": []}', '{"results": [{"n": 1, "match": "false"}, {"n": 2, "match": "true"}]}'):
        compared = rc.parse_text_compare(reply, pairs)
        assert compared == {}
        result = rc.judge(plan, [[SEEN], [SEEN]], compared, frame_asset_id="ast_f", model_id="m")
        assert _status(result, "CONAN_FACE")["status"] == "uncertain"


def test_names_match_a_whole_name_or_a_word_only_one_listed_name_has() -> None:
    kogoro = rc.Person(code="char_kogoro_mori", name="Kogoro Mori", who="Kogoro Mori", in_cast=True, profile=None)
    ran = rc.Person(code=RAN, name="Ran Mori", who="Ran Mori", in_cast=True, profile=None)
    found, rest = rc.match_people([{"name": "Ran"}, {"name": "Mori"}, {"name": "Kogoro Mori (detective)"},
                                   {"name": "Ran Mori"}], [kogoro, ran])
    assert found == {RAN: {"name": "Ran"}, "char_kogoro_mori": {"name": "Kogoro Mori (detective)"}}
    # "Mori" names both: no match; the second description of Ran is dropped, not a stranger.
    assert rest == [{"name": "Mori"}]
    gin = rc.Person(code="char_gin", name="Gin", who="Gin", in_cast=True, profile=None)
    assert rc.match_people([{"name": "imagine"}], [gin])[0] == {}


def test_a_pov_cast_member_does_not_hide_a_stranger() -> None:
    stranger = {"name": "unknown", "present": True, "regions_seen": ["full_body"]}
    result = _judge([_conan(), _ran(True, planned_in_frame=False)], [SEEN, stranger], [SEEN])
    assert [u["code"] for u in result.unexpected] == ["UNEXPECTED_PERSON_PRESENT"]


def test_the_scale_is_compared_without_the_age_stage_a_was_told() -> None:
    conan = _conan()
    applied = next(a for a in conan.rules if isinstance(a, cr.Applied) and a.rule.rule_id == "CONAN_SCALE")
    assert rc.expected_text(conan.profile, applied) == "about 4 heads tall"


def test_a_character_without_an_identity_image_neither_matches_nor_fails_the_reference() -> None:
    from muse_orchestrator.services.frame_qc import parse_verdict

    reply = json.dumps({"characters": [{"code": "char_a", "present": True, "matches_reference": False,
                                        "screen_side": "left"}], "checks": [], "issues": []})
    plain = parse_verdict(reply, ["char_a"], checklist=[])
    assert plain["verdict"] == "review" and plain["characters"][0]["matches_reference"] is False
    text_only = parse_verdict(reply, ["char_a"], checklist=[], without_reference={"char_a"})
    assert text_only["verdict"] == "pass" and text_only["characters"][0]["matches_reference"] is None


class FailingChat(FakeChat):
    """Answers the scripted replies, then fails like a gateway that went away."""

    async def chat_completion(self, messages, model, *, timeout=None):  # noqa: ANN001
        if not self.replies:
            from muse_orchestrator.providers.base import ErrorCategory, ProviderFailure
            raise ProviderFailure(ErrorCategory.UPSTREAM_5XX, "gateway gone", 502, True)
        return await super().chat_completion(messages, model, timeout=timeout)


async def test_a_provider_failure_in_the_identity_group_keeps_the_rest_of_the_check(env) -> None:  # noqa: F811
    client, maker, _pool = env
    pid, cid = await _setup(client)
    shot = await _shot_with_frame(client, maker, pid, cid)
    await install_ready_conan(client, maker, pid, cid)
    await client.post(f"/api/v1/projects/{pid}/first-frame-qc", json={"connection_id": cid, "shot_ids": [shot["id"]]})
    main = json.dumps({"characters": [{"code": c, "present": True, "matches_reference": True,
                                       "screen_side": "left" if "yuka" in c else "right"} for c in shot["subject_codes"]],
                       "checks": [{"n": n, "ok": True, "seen": "as described"} for n in range(1, 25)], "issues": []})
    chat = FailingChat([main])
    async with maker() as session:
        service = FrameQcService(StudioRepository(session), provider_factory=lambda _c: chat, sleep=_no_sleep)
        assert await service.run_batch(pid, [shot["id"]]) == {shot["id"]: "done"}
    qc = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])["first_frame_qc"]
    assert qc["state"] == "done" and qc["verdict"] == "review" and qc["characters"]
    assert "gateway gone" in qc["identity"]["error"]


async def _no_sleep(_seconds: float) -> None:
    return None


def test_a_prop_noun_drops_colours_and_details() -> None:
    assert rc._bare_noun("silver wristwatch") == "wristwatch"
    assert rc._bare_noun("watch with a red strap") == "watch"
    assert rc._bare_noun("large black-rimmed glasses") == "glasses"
