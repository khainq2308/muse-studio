"""Continuity rules of Character DNA version 2 (docs/CHARACTER_DNA_SPEC.md 9.1–9.2, 13.1; step 1D)."""
from __future__ import annotations

import copy
from types import SimpleNamespace

import pytest
from pydantic import ValidationError
from sqlalchemy import select

from muse_orchestrator.models.domain import StoryBibleEntry
from muse_orchestrator.services import character_dna as dna
from muse_orchestrator.services import character_rules as cr
from muse_orchestrator.services.character_prompt import PromptBudget, first_frame_block
from muse_orchestrator.services.prop_states import SceneInput, ShotPropsInput, SignatureDefault, build_timeline
from muse_orchestrator.services.shot_context import applied_rules, build_context, dna_blocks
from muse_orchestrator.services.shot_state import REGIONS, Placement, SceneEntryState, ShotState, effective_state
from tests.test_character_dna import _project, _spec_example, harness  # noqa: F401 - pytest fixture
from tests.test_character_references import NOW, _typed

CONAN = "char_conan_edogawa"
NAMES = {CONAN: "Conan Edogawa"}


def _ready_but_rules() -> dna.CharacterDnaV2:
    """The spec example with its sheets and hair views approved: only the rules are missing."""
    return dna.apply_changes(_typed(), [
        {"path": "hair.views.front", "value": "spiky fringe over the forehead"},
        {"path": "hair.views.back", "value": "rounded short hair"},
    ], source=None, now=NOW)


def _with_rules(profile: dna.CharacterDnaV2 | None = None) -> dna.CharacterDnaV2:
    p = cr.add_proposed_rules(profile or _ready_but_rules(), CONAN, now=NOW)
    return cr.approve_rules(p, [r.rule_id for r in p.rules], now=NOW)


def _rule(profile: dna.CharacterDnaV2, rule_id: str) -> dna.Rule:
    return next(r for r in profile.rules if r.rule_id == rule_id)


# --- schema --------------------------------------------------------------------------------------

def test_rule_regions_are_the_shot_state_regions() -> None:
    assert dna.RULE_REGIONS == REGIONS


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"expected": {"type": "prop_at", "prop_id": "umbrella", "body_part": "hand", "side": "left"}}, "unknown signature prop"),
        ({"source_paths": ["hair.colour"]}, "unknown field"),
        ({"expected": {"type": "attribute_equals", "path": "voice"}, "source_paths": ["voice"]}, "cannot be checked by vision"),
        ({"expected": {"type": "proportion", "relative_to": "char_ran_mori", "ratio": 0.6}}, "ratio_measure"),
        ({"applies_when": {"outfit_ids": ["winter"]}}, "unknown outfits"),
    ],
)
def test_a_rule_must_fit_its_profile(change: dict, message: str) -> None:
    data = _with_rules().model_dump(mode="json")
    rule = next(r for r in data["rules"] if r["rule_id"] == "CONAN_HAIR_COLOR")
    rule.update(change)
    with pytest.raises(ValidationError, match=message):
        dna.CharacterDnaV2.model_validate(data)


def test_rule_ids_are_unique() -> None:
    data = _with_rules().model_dump(mode="json")
    data["rules"].append(copy.deepcopy(data["rules"][0]))
    with pytest.raises(ValidationError, match="unique"):
        dna.CharacterDnaV2.model_validate(data)


# --- proposals and readiness (9.1 coverage, 13.1) --------------------------------------------------

def test_proposals_cover_the_critical_paths_props_and_outfit_with_colour_vocabularies() -> None:
    rules = {r.rule_id: r for r in cr.proposed_rules(_ready_but_rules(), CONAN)}
    assert {"CONAN_FACE", "CONAN_EYE_COLOR", "CONAN_HAIR_COLOR", "CONAN_HAIR_STYLE", "CONAN_SCALE",
            "CONAN_GLASSES", "CONAN_WATCH", "CONAN_EPISODE_OUTERWEAR", "CONAN_EPISODE_LOWER"} <= set(rules)
    assert all(r.status == "proposed" for r in rules.values())
    hair = rules["CONAN_HAIR_COLOR"].expected
    assert hair.accept == [["black"]] and hair.reject == ["brown"]
    blazer = rules["CONAN_EPISODE_OUTERWEAR"].expected
    assert blazer.accept == [["navy"]] and "royal blue" in blazer.reject
    assert rules["CONAN_EPISODE_LOWER"].expected.accept == [["grey", "gray"]]
    assert rules["CONAN_EPISODE_OUTERWEAR"].applies_when.outfit_ids == ["episode"]
    # A shape is compared as text, not by a vocabulary.
    assert rules["CONAN_HAIR_STYLE"].expected.accept == []
    watch = rules["CONAN_WATCH"]
    assert (watch.expected.body_part, watch.expected.side) == ("wrist", "left")
    assert [(f.type, getattr(f, "side", None)) for f in watch.forbidden] == [("prop_at", "right"), ("prop_absent", None)]
    assert watch.severity == "critical" and watch.visible_when == ["left_wrist", "right_wrist"]


def test_proposals_use_approved_values_only_and_skip_existing_rules() -> None:
    unapproved = dna.CharacterDnaV2.model_validate(_spec_example())
    assert "face.signature" not in dna.approved_values(unapproved)
    assert "CONAN_FACE" not in {r.rule_id for r in cr.proposed_rules(unapproved, CONAN)}
    once = cr.add_proposed_rules(_ready_but_rules(), CONAN, now=NOW)
    assert cr.proposed_rules(once, CONAN) == []


def test_readiness_needs_approved_rules_for_critical_paths_and_signature_props() -> None:
    proposed = cr.add_proposed_rules(_ready_but_rules(), CONAN, now=NOW)
    assert "an approved rule for hair.color" in dna.readiness(proposed)
    assert "an approved rule for the signature prop 'watch'" in dna.readiness(proposed)
    assert dna.readiness(_with_rules()) == []
    without_watch = cr.delete_rules(_with_rules(), ["CONAN_WATCH"], now=NOW)
    assert dna.readiness(without_watch) == ["an approved rule for the signature prop 'watch'"]


def test_an_edited_value_sends_the_rules_citing_it_back_to_proposed() -> None:
    profile = dna.apply_changes(_with_rules(), [{"path": "hair.color", "value": "dark brown"}], source=None, now=NOW)
    assert _rule(profile, "CONAN_HAIR_COLOR").status == "proposed"
    assert _rule(profile, "CONAN_HAIR_STYLE").status == "approved"
    assert "an approved rule for hair.color" in dna.readiness(profile)


def test_operator_rules_are_approved_and_unknown_ids_are_refused() -> None:
    profile = cr.add_proposed_rules(_ready_but_rules(), CONAN, now=NOW)
    edited = _rule(profile, "CONAN_HAIR_COLOR").model_dump(mode="json")
    edited["severity"] = "critical"
    profile = cr.put_rules(profile, [edited], now=NOW)
    assert _rule(profile, "CONAN_HAIR_COLOR").status == "approved"
    assert _rule(profile, "CONAN_HAIR_COLOR").severity == "critical"
    with pytest.raises(dna.DnaEditError, match="unknown rule"):
        cr.approve_rules(profile, ["CONAN_TAIL"], now=NOW)


# --- vocabulary (stage B of the QC reliability pilot) ----------------------------------------------

@pytest.mark.parametrize(
    ("value", "seen", "status"),
    [
        ("black", "black", "pass"),
        ("black", "dark brown (near-black)", "fail"),
        ("navy blazer", "navy blue blazer", "pass"),
        ("navy blazer", "royal-blue blazer", "fail"),
        ("navy blazer", "green blazer", "fail"),
        ("grey shorts", "light gray shorts", "pass"),
        ("grey shorts", "blue-grey shorts", "fail"),
        ("white shirt, red bow tie", "white shirt with a red bow tie", "pass"),
        # The bow tie is left out of the description (seen from the side): no contradiction.
        ("white shirt, red bow tie", "white collared shirt", "uncertain"),
        ("white shirt, red bow tie", "white shirt with a green tie", "fail"),
        # Punctuation does not hide a word.
        ("black", "dark brown, short", "fail"),
        ("black", "black with dark brown.", "fail"),
        # "navy blue" is one colour.
        ("navy blue blazer", "navy blazer", "pass"),
    ],
)
def test_vocabulary_decides_colours_by_word(value: str, seen: str, status: str) -> None:
    accept, reject = cr.vocabulary(value)
    predicate = dna.AttributeEquals(type="attribute_equals", path="hair.color", accept=accept, reject=reject)
    assert cr.vocabulary_status(predicate, seen) == status


# --- applicability (9.2: not_applicable only from conditions, outfit or story state) ----------------

def test_outfit_rules_apply_only_to_their_known_outfit() -> None:
    rule = _rule(_with_rules(), "CONAN_EPISODE_OUTERWEAR")
    assert isinstance(cr.apply_rule(rule, cr.RuleScope(outfit_id="episode")), cr.Applied)
    assert "not known" in cr.apply_rule(rule, cr.RuleScope(outfit_id=None))
    assert "wears 'uniform'" in cr.apply_rule(rule, cr.RuleScope(outfit_id="uniform"))
    # A rule without an outfit applies whatever is worn.
    assert isinstance(cr.apply_rule(_rule(_with_rules(), "CONAN_HAIR_COLOR"), cr.RuleScope(outfit_id=None)), cr.Applied)


def test_conditions_must_hold() -> None:
    data = _rule(_with_rules(), "CONAN_HAIR_COLOR").model_dump(mode="json")
    data["applies_when"]["conditions"] = [{"type": "action", "keyword": "takes off his hat"}]
    rule = dna.Rule.model_validate(data)
    assert isinstance(cr.apply_rule(rule, cr.RuleScope(outfit_id="episode", action="Conan takes off his hat")), cr.Applied)
    assert "condition" in cr.apply_rule(rule, cr.RuleScope(outfit_id="episode", action="Conan waits"))


def test_the_story_state_moves_or_removes_the_prop_expectation() -> None:
    watch = _rule(_with_rules(), "CONAN_WATCH")
    stored = cr.RuleScope(outfit_id="episode", props={"watch": cr.PropPlace("gone", reason="the prop is stored")})
    assert cr.apply_rule(watch, stored) == "the prop is stored"
    moved = cr.apply_rule(watch, cr.RuleScope(outfit_id="episode", props={"watch": cr.PropPlace("state", "hand", "right")}))
    assert isinstance(moved, cr.Applied)
    assert (moved.expected.body_part, moved.expected.side) == ("hand", "right") and moved.forbidden == []
    pocket = cr.apply_rule(watch, cr.RuleScope(outfit_id="episode", props={"watch": cr.PropPlace("state", "pocket", "left")}))
    assert "out of sight" in pocket


# --- prompt lines (8.5) ------------------------------------------------------------------------------

def test_prompt_lines_follow_planned_regions_and_skip_minor_rules() -> None:
    profile = _with_rules()
    applied = [cr.apply_rule(r, cr.RuleScope(outfit_id="episode")) for r in profile.rules]
    keep, avoid = cr.prompt_lines(profile, applied, ["face", "hair_front", "upper_body"])
    assert "glasses" in keep and "wristwatch" not in keep  # the wrists are not planned
    assert "brown hair" in avoid and "royal blue blazer" in avoid
    assert "brown eyes" not in avoid  # the eye colour rule is minor
    keep, avoid = cr.prompt_lines(profile, applied, ["full_body"])
    assert "wristwatch on the left wrist (the character's own left)" in keep
    assert "wristwatch on the right wrist" in avoid
    keep, _avoid = cr.prompt_lines(profile, applied, ["full_body"], named_props=["watch"])
    assert "wristwatch" not in keep  # the prop state line already names it


def test_keep_follows_the_view_and_avoid_follows_the_core_parts() -> None:
    profile = _with_rules()
    character = effective_state(ShotState(), cast=[CONAN], names=NAMES, shot_size="close_up", composition="", action="",
                                action_start="", direction="", outfit_overrides={}, outfits={CONAN: ("episode", "active")},
                                has_dialogue=False, prop_words=[]).characters[CONAN]
    text = first_frame_block("Conan", profile, character, cast=[CONAN], props=[], words=400,
                             keep="Keep: glasses", avoid="Avoid: brown hair").text
    assert text.index("Keep: glasses") < text.index("hair: black") < text.index("Avoid: brown hair")
    assert first_frame_block("Conan", profile, character, cast=[CONAN], props=[], words=400).text == \
        first_frame_block("Conan", profile, character, cast=[CONAN], props=[], words=400, keep="", avoid="").text


# --- shot context: story state of the prop, lint -----------------------------------------------------

def _context(profile: dna.CharacterDnaV2, props: dict | None = None, *, ready: bool = True, shot_size: str = "wide",
             extra: dict | None = None):
    entry = SimpleNamespace(code_name=CONAN, entry_type="character", display_name="Conan Edogawa",
                            mutable_attributes={"dna": profile.model_dump(mode="json")}, reference_asset_ids=[])
    watch = next(p for p in profile.signature_props if p.id == "watch")
    definition = watch.prop_code or f"{CONAN}.watch"
    states = ShotState.model_validate({"props": props or {}}).props
    timeline = build_timeline(
        [SceneInput("sc1", SceneEntryState(link="story_start"), [ShotPropsInput("s1", states, [], {})])],
        [SignatureDefault(definition, CONAN, Placement(body_part="wrist", side="left"))], {CONAN: "episode"},
    )
    shot = SimpleNamespace(id="s1", shot_state=None)
    values = {"subject_codes": [CONAN], "shot_size": shot_size, "camera_angle": "eye_level", "composition": "",
              "action": "Conan waits", "action_start": "", "outfit_overrides": {}, "dialogue_lines": [],
              "prop_codes": [], "shot_state": {"props": props or {}}}
    return build_context(shot=shot, values=values, direction="", names=NAMES, entries={CONAN: entry, **(extra or {})},
                         timeline=timeline, profiles={CONAN: profile} if ready else {}), definition


def test_a_stored_watch_makes_the_watch_rule_not_applicable_in_the_shot() -> None:
    profile = _with_rules()
    context, definition = _context(profile)
    statuses = {a.rule.rule_id if isinstance(a, cr.Applied) else a[0]: a for a in applied_rules(context, CONAN, profile, opening=True)}
    assert isinstance(statuses["CONAN_WATCH"], cr.Applied)
    stored, _ = _context(profile, {f"{definition}#1": {"state": "stored", "container": "his pocket"}})
    result = {a[0]: a[1] for a in applied_rules(stored, CONAN, profile, opening=True) if not isinstance(a, cr.Applied)}
    assert result == {"CONAN_WATCH": "the prop is stored"}


def test_the_character_block_carries_the_rule_lines() -> None:
    profile = _with_rules()
    context, _definition = _context(profile, shot_size="close_up")
    block = dna_blocks(context, {CONAN: profile}, NAMES, PromptBudget(200, 400), kind="first_frame")[CONAN]
    assert block.startswith("Conan Edogawa: Keep: large black-rimmed glasses on the face;")
    assert "Avoid: brown hair; royal blue blazer" in block
    # The watch is named by its prop state line, so Keep does not repeat it.
    assert block.count("left wrist") == 1


def test_lint_warns_about_a_v2_character_that_is_not_ready_and_a_state_a_rule_forbids() -> None:
    not_ready = cr.add_proposed_rules(_ready_but_rules(), CONAN, now=NOW)
    context, _ = _context(not_ready, ready=False)
    assert [i.code for i in context.issues] == ["CHARACTER_NOT_READY"]
    profile = _with_rules()
    context, definition = _context(profile)
    assert context.issues == []
    right = {f"{definition}#1": {"state": "worn", "holder": CONAN, "placement": {"body_part": "wrist", "side": "right"}}}
    context, _ = _context(profile, right)
    assert [i.code for i in context.issues] == ["RULE_CONTRADICTED_BY_STATE"]
    # Named by what the rule covers, not by its id.
    assert "đạo cụ đặc trưng của" in context.issues[0].message
    assert "CONAN_WATCH" not in context.issues[0].message


# --- API -----------------------------------------------------------------------------------------

async def test_rules_are_proposed_approved_written_and_deleted_through_the_api(harness) -> None:  # noqa: F811
    client, session_factory = harness
    project_id = await _project(client)
    base = f"/api/v1/projects/{project_id}/story-bible/{CONAN}/dna"
    assert (await client.post(f"{base}/upgrade", json={"dry_run": False})).status_code == 200
    async with session_factory() as session:
        entry = (await session.execute(select(StoryBibleEntry).where(
            StoryBibleEntry.project_id == project_id, StoryBibleEntry.code_name == CONAN))).scalar_one()
        entry.mutable_attributes = {**entry.mutable_attributes, "dna": _ready_but_rules().model_dump(mode="json")}
        await session.commit()

    proposed = await client.post(f"{base}/rules/propose")
    assert proposed.status_code == 200, proposed.text
    rules = proposed.json()["profile"]["rules"]
    assert {r["status"] for r in rules} == {"proposed"}
    assert "an approved rule for hair.color" in proposed.json()["readiness"]

    approved = await client.post(f"{base}/rules/approve", json={"rule_ids": [r["rule_id"] for r in rules]})
    assert approved.status_code == 200 and approved.json()["readiness"] == []

    edited = {**next(r for r in rules if r["rule_id"] == "CONAN_EYE_COLOR"), "severity": "major"}
    written = await client.post(f"{base}/rules", json={"rules": [edited]})
    assert written.status_code == 200, written.text
    eye = next(r for r in written.json()["profile"]["rules"] if r["rule_id"] == "CONAN_EYE_COLOR")
    assert (eye["severity"], eye["status"]) == ("major", "approved")

    bad = await client.post(f"{base}/rules", json={"rules": [{**edited, "source_paths": ["hair.colour"]}]})
    assert bad.status_code == 422 and bad.json()["category"] == "dna_rule_invalid"
    deleted = await client.post(f"{base}/rules/delete", json={"rule_ids": ["CONAN_WATCH"]})
    assert deleted.json()["readiness"] == ["an approved rule for the signature prop 'watch'"]
    unknown = await client.post(f"{base}/rules/approve", json={"rule_ids": ["CONAN_TAIL"]})
    assert unknown.status_code == 422


async def test_making_a_character_ready_recompiles_its_shots(harness) -> None:  # noqa: F811
    client, session_factory = harness
    project_id = await _project(client)
    base = f"/api/v1/projects/{project_id}/story-bible/{CONAN}/dna"
    assert (await client.post(f"{base}/upgrade", json={"dry_run": False})).status_code == 200
    async with session_factory() as session:
        entry = (await session.execute(select(StoryBibleEntry).where(
            StoryBibleEntry.project_id == project_id, StoryBibleEntry.code_name == CONAN))).scalar_one()
        entry.mutable_attributes = {**entry.mutable_attributes, "dna": _ready_but_rules().model_dump(mode="json")}
        await session.commit()

    async def conan_prompts() -> list[str]:
        shots = (await client.get(f"/api/v1/projects/{project_id}/shots")).json()
        return [s["prompt_final"] for s in shots if CONAN in s["subject_codes"]]

    proposed = (await client.post(f"{base}/rules/propose")).json()["profile"]["rules"]
    assert not any("Avoid: brown hair" in p for p in await conan_prompts())
    await client.post(f"{base}/rules/approve", json={"rule_ids": [r["rule_id"] for r in proposed]})
    # Ready now: the shots were recompiled with the DNA block and its rule lines, without another edit.
    assert any("Avoid: brown hair" in p for p in await conan_prompts())


def test_rule_edits_enter_the_history_and_bump_the_profile_version() -> None:
    proposed = cr.add_proposed_rules(_ready_but_rules(), CONAN, now=NOW)
    approved = cr.approve_rules(proposed, ["CONAN_WATCH"], now="2026-10-31T01:00:00Z")
    assert approved.versions.profile == proposed.versions.profile + 1
    last = approved.history[-1]
    assert (last.path, last.before, last.after, last.status) == ("rules.CONAN_WATCH", "proposed", "approved", "approved")
    gone = cr.delete_rules(approved, ["CONAN_WATCH"], now=NOW).history[-1]
    assert (gone.path, gone.after, gone.status) == ("rules.CONAN_WATCH", None, "missing")
    # Approving an approved rule changes nothing.
    assert cr.approve_rules(approved, ["CONAN_WATCH"], now=NOW).versions.profile == approved.versions.profile


# --- review findings (2026-10-31) --------------------------------------------------------------------

def test_only_colour_paths_get_a_vocabulary() -> None:
    profile = dna.apply_changes(_ready_but_rules(), [{"path": "hair.style", "value": "short black spiky hair"}],
                                source=None, now=NOW)
    rules = {r.rule_id: r for r in cr.proposed_rules(profile, CONAN)}
    assert rules["CONAN_HAIR_STYLE"].expected.accept == [] and rules["CONAN_HAIR_STYLE"].expected.reject == []


def test_a_hand_off_with_an_unknown_hand_expects_either_hand_and_looks_at_the_hands() -> None:
    watch = _rule(_with_rules(), "CONAN_WATCH")
    moved = cr.apply_rule(watch, cr.RuleScope(outfit_id="episode", props={"watch": cr.PropPlace("state", "hand", "unknown")}))
    assert isinstance(moved, cr.Applied)
    assert (moved.expected.body_part, moved.expected.side) == ("hand", "none")
    assert moved.regions == ("left_hand", "right_hand")
    right = cr.apply_rule(watch, cr.RuleScope(outfit_id="episode", props={"watch": cr.PropPlace("state", "hand", "right")}))
    assert right.regions == ("right_hand",)


def test_conditions_match_whole_words() -> None:
    data = _rule(_with_rules(), "CONAN_HAIR_COLOR").model_dump(mode="json")
    data["applies_when"]["conditions"] = [{"type": "weather", "equals": "rain"}]
    rule = dna.Rule.model_validate(data)
    assert isinstance(cr.apply_rule(rule, cr.RuleScope(outfit_id="episode", weather="heavy rain at night")), cr.Applied)
    assert isinstance(cr.apply_rule(rule, cr.RuleScope(outfit_id="episode", weather="rocky terrain")), str)


def test_a_long_hair_view_never_pushes_the_hair_colour_out_of_a_tight_budget() -> None:
    long_view = "a fringe of separate pointed locks " * 8
    profile = dna.apply_changes(_with_rules(), [{"path": "hair.views.front", "value": long_view.strip()}], source=None, now=NOW)
    character = effective_state(ShotState(), cast=[CONAN], names=NAMES, shot_size="close_up", composition="", action="",
                                action_start="", direction="", outfit_overrides={}, outfits={CONAN: ("episode", "active")},
                                has_dialogue=False, prop_words=[]).characters[CONAN]
    block = first_frame_block("Conan", profile, character, cast=[CONAN], props=[], words=40, avoid="Avoid: brown hair")
    assert "Avoid: brown hair" in block.text and "hair: black" in block.text and "hair_view" in block.omitted


def test_a_long_avoid_line_never_pushes_the_outfit_out_of_the_budget() -> None:
    # Conan, 2026-10-31: Keep and Avoid used the whole budget and the prompt never said "navy blazer".
    profile = _with_rules()
    character = effective_state(ShotState(), cast=[CONAN], names=NAMES, shot_size="medium", composition="", action="",
                                action_start="", direction="", outfit_overrides={}, outfits={CONAN: ("episode", "active")},
                                has_dialogue=False, prop_words=[]).characters[CONAN]
    avoid = "Avoid: " + "; ".join(["one upright pointed cowlick at the top of the head, on his own right side"] * 3)
    full = first_frame_block("Conan", profile, character, cast=[CONAN], props=[], words=400, avoid=avoid).text
    outfit = full[full.index("wearing"):].split(";")[0]
    words = len(full[:full.index(outfit) + len(outfit)].split()) + 3  # room for the outfit, not for Avoid
    block = first_frame_block("Conan", profile, character, cast=[CONAN], props=[], words=words, avoid=avoid)
    assert outfit in block.text and "avoid" in block.omitted


def test_a_held_prop_is_named_in_the_character_block_and_the_eyes_are_said_once() -> None:
    profile = dna.apply_changes(_with_rules(), [{"path": "face.eyes.shape", "value": "large round wide-open eyes"}],
                                source=None, now=NOW)
    watch = SimpleNamespace(code_name="prop_tranq_watch", entry_type="prop", display_name="Tranq Watch",
                            mutable_attributes={}, reference_asset_ids=[])
    context, _definition = _context(profile, shot_size="wide", extra={"prop_tranq_watch": watch})
    block = dna_blocks(context, {CONAN: profile}, NAMES, PromptBudget(200, 400), kind="first_frame")[CONAN]
    assert "Tranq Watch worn by Conan Edogawa on the left wrist" in block
    close, _ = _context(profile, shot_size="close_up", extra={"prop_tranq_watch": watch})
    text = dna_blocks(close, {CONAN: profile}, NAMES, PromptBudget(200, 400), kind="first_frame")[CONAN]
    assert "large round wide-open eyes, blue eyes" in text and "eyes blue eyes" not in text
    assert dna.eyes_phrase({"face.eyes.shape": "large, round", "face.eyes.color": "blue"}) == "large, round blue eyes"


def test_a_signature_strand_on_one_side_gets_a_side_rule_judged_like_a_prop_side() -> None:
    from muse_orchestrator.services import rule_check as rc

    strand = "one upright pointed cowlick at the top of the head, on his own left side"
    profile = dna.apply_changes(_with_rules(), [{"path": "hair.signature_strands", "value": [strand]}], source=None, now=NOW)
    rule = next(r for r in cr.proposed_rules(profile, CONAN) if r.rule_id == "CONAN_COWLICK_SIDE")
    assert (rule.expected.accept, rule.expected.reject) == ([["left"]], ["right"])
    assert rule.prompt_keep == strand and rule.prompt_avoid.endswith("on his own right side")
    applied = cr.apply_rule(rule, cr.RuleScope(outfit_id="episode"))
    person = rc.Person(code=CONAN, name="Conan Edogawa", who="Conan Edogawa", in_cast=True, profile=profile, rules=[applied])
    plan = rc.plan([person], "", "")
    prompt = rc.describe_prompt(plan.people, False)
    assert "hair_strands" in prompt and "cowlick" in prompt and "on his own left" not in prompt
    base = {"name": "Conan Edogawa", "present": True, "regions_seen": ["hair_front"]}
    for seen, status in (("a cowlick on top, on his right side", "fail"), ("upright tuft on top, left side", "pass"),
                         ("a cowlick on top, centre", "uncertain")):
        result = rc.judge(plan, [[{**base, "hair_strands": seen}]], {}, frame_asset_id=None, model_id="m")
        assert result.rules[0]["status"] == status, seen
    # Strands that name no side, or both, get no side rule.
    both = dna.apply_changes(_with_rules(), [{"path": "hair.signature_strands", "value": ["tufts on the left and right"]}],
                             source=None, now=NOW)
    assert not [r for r in cr.proposed_rules(both, CONAN) if r.rule_id.endswith("_SIDE")]


def test_the_frame_check_reads_the_look_of_a_ready_profile_not_the_version_1_text() -> None:
    from muse_orchestrator.services.frame_qc import qc_prompt

    shot = SimpleNamespace(composition="", action_start="", shot_size="medium", camera_angle="eye_level",
                           subject_codes=[CONAN], outfit_overrides={}, emotion="")
    old = {"current_outfit": "blue blazer, light blue shorts"}
    entry = SimpleNamespace(display_name="Conan Edogawa", immutable_traits="hair: dark brown hair",
                            mutable_attributes={**old, "dna": _with_rules().model_dump(mode="json")})
    prompt = qc_prompt(shot, [(CONAN, entry, None)])
    assert "navy blazer" in prompt and "hair: black" in prompt
    assert "light blue shorts" not in prompt and "dark brown hair" not in prompt
    # Not ready yet: the version-1 text stays.
    entry.mutable_attributes = {**old, "dna": _ready_but_rules().model_dump(mode="json")}
    assert "light blue shorts" in qc_prompt(shot, [(CONAN, entry, None)])
