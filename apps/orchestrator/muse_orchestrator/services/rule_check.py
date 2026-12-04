"""The ``identity`` group of a frame check: rules judged on what one image shows (spec 9.2–9.4; step 1D).

Method from the QC reliability pilot (docs/evidence/muse2api/2026-10-30-qc-reliability-pilot.md):

- **Stage A, blind description:** the model sees **the frame only** (no reference sheet) and lists every
  person it sees; the cast is named by age and sex only, never by a value a rule checks. For each
  person it reports the regions it can see, the attributes the rules need and where each signature
  prop is (body part and the person's own side). It runs **twice, independently**, when a critical
  rule is judged.
- **Stage B:** code compares a described colour with the rule's vocabulary and a described prop place
  with the predicates; a shape (face, hairstyle, build) is compared as text by a text-only prompt.
- A **critical** rule passes only when both descriptions agree; a disagreement is ``uncertain``.

Statuses (9.2): ``not_applicable`` (from the story only: outfit, conditions, prop state),
``not_visible`` (the image does not show the region), ``uncertain`` (shown but not judgeable),
``pass``, ``fail``. A ``fail`` without a description of what was seen is ``uncertain``. Each result is
advisory and ``unconfirmed`` until its category is measured reliable (9.3, 13.4). Pure: callers send
the prompts and pass the replies.
"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from muse_orchestrator.services.character_dna import (
    RULE_CATEGORY_WORDS,
    BODY_PARTS,
    RULE_REGIONS,
    AttributeEquals,
    CharacterDnaV2,
    PropAbsent,
    PropAt,
    approved_values,
    observed_key,
)
from muse_orchestrator.services.character_rules import (
    Applied,
    RuleScope,
    apply_rule,
    approved_rules,
    expand_regions,
    vocabulary_status,
)
from muse_orchestrator.services.sheet_check import compare_prompt

STATUSES = ("not_applicable", "not_visible", "uncertain", "pass", "fail")
# Categories whose measured accuracy met the stage targets of 13.4; until then every fail is
# "unconfirmed" (the pilot measured on 30 frames: a diagnostic, not a gate).
RELIABLE_CATEGORIES: frozenset[str] = frozenset()
# What stage A is asked for each attribute key.
ATTRIBUTES: dict[str, str] = {
    "hair_color": "hair colour (exact shade)",
    "hair_length": "hair length",
    "hair_style": "hairstyle: shape, fringe, strands that stick out",
    # One tuft only: asked for every strand, the description named the side locks too and a rule's
    # reject word matched them (Conan's cowlick on his left failed for "strands on his right", 2026-10-31).
    "hair_strands": ("the single tallest tuft standing UPRIGHT on top of the head (a cowlick), not the fringe or "
                     "the locks over the ears: on which of the person's OWN sides it stands (left, right or centre), "
                     "or none"),
    "eye_color": "eye colour (exact shade)",
    "eye_shape": "eye shape and size",
    "face": "face shape and its notable features",
    "skin_tone": "skin tone",
    "build": "body proportions: how many heads tall, child or adult build",
    "top": "shirt and anything at the neck (tie, bow tie) with colours",
    "outer_layer": "jacket, blazer, cardigan, vest or hoodie with its exact colour shade",
    "bottom": "trousers, shorts or skirt with its exact colour shade",
    "footwear": "shoes and socks with colours",
}
_UNSEEN = ("not_visible", "not visible", "unseen", "hidden", "n/a", "out of frame", "cannot see")
_EXTRAS = re.compile(r"\b(?:crowd|passers?[- ]?by|passersby|bystanders?|extras|onlookers)\b|đám đông|người qua đường", re.I)
_JSON = re.compile(r"\{.*\}", re.DOTALL)


@dataclass(frozen=True)
class Person:
    """A character the check may see: the cast and the ready Story Bible characters outside it."""

    code: str
    name: str
    who: str                       # name, sex and apparent age: nothing a rule checks
    in_cast: bool
    profile: CharacterDnaV2 | None
    rules: Sequence[Applied | tuple[str, str]] = ()   # applied rules, or (rule id, why not applicable)
    planned: Sequence[str] = ()    # regions the shot plans for this character at this moment
    planned_in_frame: bool = True
    coverage: str = ""             # the check's reference coverage of this character (6.6)


@dataclass
class IdentityResult:
    rules: list[dict[str, Any]] = field(default_factory=list)
    presence: list[dict[str, Any]] = field(default_factory=list)
    unexpected: list[dict[str, Any]] = field(default_factory=list)
    review: bool = False
    needs_a_look: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    issues: list[str] = field(default_factory=list)

    def record(self) -> dict[str, Any]:
        return {"rules": self.rules, "presence": self.presence, "unexpected": self.unexpected,
                "review": self.review, "needs_a_look": self.needs_a_look, "warnings": self.warnings,
                "issues": self.issues}


def outside_cast_rules(profile: CharacterDnaV2) -> list[Applied | tuple[str, str]]:
    """Rules of a character the shot does not cast: nothing says what it wears or holds, so outfit
    rules do not apply and props are expected at their anchor."""
    out: list[Applied | tuple[str, str]] = []
    for rule in approved_rules(profile):
        applied = apply_rule(rule, RuleScope(outfit_id=None))
        out.append((rule.rule_id, applied) if isinstance(applied, str) else applied)
    return out


def who(profile: CharacterDnaV2 | None, name: str) -> str:
    """How stage A tells people apart: name, sex and apparent age only."""
    if profile is None:
        return name
    a = approved_values(profile)
    parts = [str(a.get("identity.gender") or "")]
    if a.get("identity.visual_age") is not None:
        parts.append(f"looks about {a['identity.visual_age']} years old")
    detail = ", ".join(p for p in parts if p)
    return f"{name}: {detail}" if detail else name


def _keys(people: Sequence[Person]) -> list[str]:
    keys: list[str] = []
    for person in people:
        for item in person.rules:
            if isinstance(item, Applied) and isinstance(item.expected, AttributeEquals):
                key = observed_key(item.expected.path)
                if key and key not in keys:
                    keys.append(key)
    return [k for k in ATTRIBUTES if k in keys]


def _props(people: Sequence[Person]) -> list[tuple[str, str]]:
    """``(prop id, what it is)`` of the signature props the rules look for."""
    found: dict[str, str] = {}
    for person in people:
        for item in person.rules:
            if not isinstance(item, Applied):
                continue
            for predicate in (item.expected, *item.forbidden):
                if isinstance(predicate, (PropAt, PropAbsent)) and person.profile is not None:
                    prop = next((p for p in person.profile.signature_props if p.id == predicate.prop_id), None)
                    noun = (prop.description if prop and prop.description else predicate.prop_id.replace("_", " "))
                    found.setdefault(predicate.prop_id, _bare_noun(noun))
    return sorted(found.items())


def _bare_noun(description: str) -> str:
    """The object without its colours, materials and details ("silver wristwatch" -> "wristwatch",
    "watch with a red strap" -> "watch"): stage A must not be told the value it describes."""
    head = re.split(r"\s+(?:with|on|in|that|which)\s+|[,;(]", description.strip(), maxsplit=1)[0]
    words = head.split()
    return words[-1] if words else description


def prop_keys(people: Sequence[Person]) -> dict[str, tuple[str, str]]:
    """``{neutral key: (prop id, noun)}``: stage A sees ``object_1``, never an id such as
    ``left_watch`` that could say what is checked."""
    return {f"object_{n}": (pid, noun) for n, (pid, noun) in enumerate(_props(people), 1)}


def describe_prompt(people: Sequence[Person], allow_extras: bool) -> str:
    cast = [p for p in people if p.in_cast]
    others = [p for p in people if not p.in_cast]
    keys = _keys(people)
    props = [(key, noun) for key, (_pid, noun) in prop_keys(people).items()]
    fields = "; ".join(f"{k}: {ATTRIBUTES[k]}" for k in keys)
    lines = [
        "Look at this anime frame. List EVERY person you can see in it, one entry each, including a person "
        "seen only in part (a hand, a back).",
        "People who may be in it: " + ("; ".join(p.who for p in cast) if cast else "nobody in particular") + ".",
    ]
    if others:
        lines.append("Other known characters, who may appear by mistake: " + "; ".join(p.who for p in others) + ".")
    lines += [
        "For each person, describe ONLY what you can see in this frame, in plain words and exact colour shades, "
        "without guessing. For anything you cannot see write not_visible; if you see it but cannot judge it "
        "(too small, dark, blurred) write uncertain. If you cannot tell which listed person it is, write the "
        "name \"unknown\".",
        f"regions_seen: the parts of that person the frame shows, from: {', '.join(RULE_REGIONS)} "
        "(left and right are the person's OWN sides).",
    ]
    if fields:
        lines.append(f"Fields: {fields}.")
    if props:
        lines.append("props: for each of these objects, where it is on that person (a body part and the person's "
                     "OWN side: left or right), or none, or not_visible: " + ", ".join(f"{pid} ({noun})" for pid, noun in props) + ".")
    example = {"name": "...", "present": True, "regions_seen": ["face"], **{k: "..." for k in keys}}
    if props:
        example["props"] = {pid: "..." for pid, _noun in props}
    lines.append("Also list each person named above that you do NOT see, with present false. present is true, "
                 "false or \"uncertain\".")
    if allow_extras:
        lines.append("Unnamed extras (a crowd, passers-by) may be in the frame; list them with the name \"extra\".")
    lines.append(f'Answer ONLY with JSON: {{"people": [{json.dumps(example)}]}}')
    return "\n".join(lines)


def parse_description(reply: str, people: Sequence[Person] = ()) -> list[dict[str, Any]]:
    """The people of a stage-A reply, their props keyed by prop id again; raises ValueError when
    there is no usable JSON."""
    ids = {key: pid for key, (pid, _noun) in prop_keys(people).items()}
    match = _JSON.search(reply or "")
    if match is None:
        raise ValueError("no JSON object in the description")
    data = json.loads(match.group(0))
    people = data.get("people") if isinstance(data, Mapping) else None
    if not isinstance(people, list):
        raise ValueError("the description lists no people")
    out = []
    for item in people[:24]:
        if not isinstance(item, Mapping):
            continue
        regions = item.get("regions_seen")
        props = item.get("props")
        out.append({
            "name": " ".join(str(item.get("name") or "unknown").split())[:80],
            "present": item.get("present", True),
            "regions_seen": [r for r in (regions if isinstance(regions, list) else []) if r in RULE_REGIONS],
            **{k: " ".join(str(item.get(k)).split())[:200] for k in ATTRIBUTES if item.get(k) is not None},
            "props": {ids.get(str(k), str(k)): " ".join(str(v).split())[:120]
                      for k, v in (props.items() if isinstance(props, Mapping) else [])},
        })
    return out


def _present(value: Any) -> str:
    if value is True or str(value).strip().lower() == "true":
        return "present"
    if value is False or str(value).strip().lower() == "false":
        return "absent"
    return "unclear"


def match_people(described: Sequence[Mapping[str, Any]], people: Sequence[Person]) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    """``({code: description}, unmatched descriptions)``. A description matches the person whose full
    name it gives, else the one person whose name has a word it gives that no other listed name has
    ("Ran" for Ran Mori, never "Mori" while Kogoro Mori is listed too). A second description of a
    person already matched is dropped, not taken for a stranger."""
    owners: dict[str, set[str]] = {}
    for person in people:
        for word in person.name.casefold().split():
            owners.setdefault(word, set()).add(person.code)
    by_code = {p.code: p for p in people}

    def find(name: str) -> Person | None:
        full = [p for p in people if re.search(rf"(?<!\w){re.escape(p.name.casefold())}(?!\w)", name)]
        if len(full) == 1:
            return full[0]
        codes = {c for w in name.split() if len(owners.get(w, ())) == 1 for c in owners[w]}
        return by_code[codes.pop()] if len(codes) == 1 else None

    found: dict[str, dict[str, Any]] = {}
    rest: list[dict[str, Any]] = []
    for item in described:
        person = find(" ".join(str(item.get("name") or "").casefold().split()))
        if person is None:
            rest.append(dict(item))
        elif person.code not in found:
            found[person.code] = dict(item)
    return found, rest


def _whole(text: str, words: Sequence[str]) -> bool:
    """Whether the value as a whole says one of ``words`` ("not_visible", "uncertain (too dark)"); a
    part of it saying so ("…, mouth not_visible") does not make the whole value unseen (live pilot,
    2026-10-31)."""
    low = " ".join(text.lower().replace("_", " ").split())
    alternatives = "|".join(re.escape(w.replace("_", " ")) for w in words)
    return re.match(rf"(?:{alternatives})(?:$|[\s,.;:(])", low) is not None


def _unseen(text: str) -> bool:
    return not text.strip() or _whole(text, _UNSEEN)


def _uncertain(text: str) -> bool:
    return _whole(text, ("uncertain", "unclear"))


def _where(text: str) -> tuple[str | None, str | None, bool]:
    """``(body part, side, absent)`` of a described prop place ("left_wrist" reads as "left wrist")."""
    low = " ".join(re.sub(r"[_\-/]", " ", text.lower()).split())
    if re.search(r"\b(?:none|no|absent|not worn|missing)\b", low) and not re.search(r"\b(?:left|right)\b", low):
        return None, None, True
    part = next((b for b in BODY_PARTS if re.search(rf"\b{b}s?\b", low)), None)
    if part is None and re.search(r"\b(?:eyes|nose)\b", low):
        part = "face"
    side = "left" if re.search(r"\bleft\b", low) else "right" if re.search(r"\bright\b", low) else None
    return part, side, False


@dataclass
class _Call:
    status: str
    seen: str


def _decide_prop(applied: Applied, desc: Mapping[str, Any]) -> _Call:
    expected = applied.expected
    text = str((desc.get("props") or {}).get(expected.prop_id, ""))
    if _unseen(text):
        return _Call("not_visible", "")
    if _uncertain(text):
        return _Call("uncertain", text)
    part, side, absent = _where(text)
    if isinstance(expected, PropAbsent):
        return _Call("pass" if absent else "fail", text)
    if absent:
        return _Call("fail", text)
    if part != expected.body_part and not (expected.body_part == "face" and part in ("face", "head")):
        return _Call("fail", text)
    if expected.side in ("left", "right") and side != expected.side:
        return _Call("fail" if side else "uncertain", text)
    return _Call("pass", text)


def _decide(applied: Applied, desc: Mapping[str, Any] | None) -> _Call | None:
    """One description's status; None when the rule needs the text comparison."""
    if desc is None or _present(desc.get("present")) == "absent":
        return _Call("not_visible", "")
    if _present(desc.get("present")) == "unclear":
        return _Call("uncertain", "")
    seen_regions = expand_regions(desc.get("regions_seen") or [])
    # A full body seen shows the body regions; a rule that needs the full body needs it seen.
    if not seen_regions & set(applied.regions):
        return _Call("not_visible", "")
    expected = applied.expected
    if isinstance(expected, (PropAt, PropAbsent)):
        return _decide_prop(applied, desc)
    key = observed_key(expected.path) if isinstance(expected, AttributeEquals) else None
    text = str(desc.get(key, "")) if key else ""
    if not key or _unseen(text):
        return _Call("not_visible", "")
    if _uncertain(text):
        return _Call("uncertain", text)
    if expected.accept or expected.reject:
        return _Call(vocabulary_status(expected, text), text)
    return None


def expected_text(profile: CharacterDnaV2, applied: Applied) -> str:
    a = approved_values(profile)
    path = applied.expected.path
    if path == "physical.head_to_body":
        # Only the proportion: stage A is told the apparent age to tell people apart, so the age and
        # the body type (which says it) would be compared with what the prompt itself said.
        return f"about {a[path]:g} heads tall" if isinstance(a.get(path), (int, float)) else ""
    return str(a.get(path) or "")


@dataclass
class Plan:
    """What the identity group asks: the people, the descriptions and the pending text pairs."""

    people: list[Person]
    allow_extras: bool
    calls: int                    # 2 when a critical rule is judged, else 1


def plan(people: Sequence[Person], composition: str, action: str) -> Plan | None:
    """None when no person has an applicable approved rule (the group is skipped)."""
    people = list(people)
    if not any(isinstance(i, Applied) for p in people for i in p.rules):
        return None
    critical = any(isinstance(i, Applied) and i.rule.severity == "critical" for p in people for i in p.rules)
    return Plan(people, bool(_EXTRAS.search(f"{composition} {action}")), 2 if critical else 1)


def text_pairs(plan_: Plan, descriptions: Sequence[Sequence[Mapping[str, Any]]]) -> list[dict[str, str]]:
    """The pairs the text comparison judges, tagged with ``{call, code, rule_id}``."""
    pairs: list[dict[str, str]] = []
    for call, described in enumerate(descriptions):
        found, _rest = match_people(described, plan_.people)
        for person in plan_.people:
            for item in person.rules:
                if not isinstance(item, Applied) or person.profile is None:
                    continue
                if call > 0 and item.rule.severity != "critical":
                    continue
                desc = found.get(person.code)
                if _decide(item, desc) is not None:
                    continue
                key = observed_key(item.expected.path)
                pairs.append({"call": str(call), "code": person.code, "rule_id": item.rule.rule_id,
                              "key": key or "", "path": item.expected.path,
                              "expected": expected_text(person.profile, item), "seen": str(desc.get(key, "")),
                              "against": "approved"})
    return pairs


def text_compare_prompt(pairs: Sequence[Mapping[str, str]]) -> str:
    # A blind description leaves features out; only a contradiction fails (9.2).
    return compare_prompt(list(pairs), omissions_match=True)


def parse_text_compare(reply: str, pairs: Sequence[Mapping[str, str]]) -> dict[tuple[str, str, str], str]:
    """``{(call, code, rule id): "pass" | "fail"}`` of the pairs the reply answers with a boolean. A
    pair it leaves out (a cut reply, ``"match": "false"`` as text) is not in the result: its rule is
    ``uncertain``, never a pass. Raises ValueError when there is no usable JSON."""
    match = _JSON.search(reply or "")
    if match is None:
        raise ValueError("no JSON object in the comparison")
    results = json.loads(match.group(0)).get("results")
    if not isinstance(results, list):
        raise ValueError("the comparison has no results")
    out: dict[tuple[str, str, str], str] = {}
    for item in results:
        n = item.get("n") if isinstance(item, Mapping) else None
        if isinstance(n, int) and 1 <= n <= len(pairs) and isinstance(item.get("match"), bool):
            pair = pairs[n - 1]
            out[(pair["call"], pair["code"], pair["rule_id"])] = "pass" if item["match"] else "fail"
    return out


def _timing_note(person: Person, applied: Applied, status: str) -> str:
    if status == "not_visible" and set(applied.regions) & expand_regions(person.planned):
        return "planned at this moment but not shown: the action may not have happened yet"
    return ""


def judge(
    plan_: Plan, descriptions: Sequence[Sequence[Mapping[str, Any]]], compared: Mapping[tuple[str, str, str], str],
    *, frame_asset_id: str | None, model_id: str, timestamp_s: float | None = 0.0,
) -> IdentityResult:
    """Rule results, presence and unexpected people of one image (9.2–9.4)."""
    result = IdentityResult()
    matched = [match_people(d, plan_.people) for d in descriptions]
    for person in plan_.people:
        descs = [m[0].get(person.code) for m in matched]
        observed = [_present(d.get("present")) if d is not None else "absent" for d in descs]
        state = observed[0] if len(set(observed)) == 1 else "unclear"
        if person.in_cast:
            result.presence.append({"code": person.code, "observed": state,
                                    "planned": "in_frame" if person.planned_in_frame else "out_of_frame"})
            if state == "absent" and person.planned_in_frame:
                result.review = True
                result.issues.append(f"Không thấy {person.name} trong khung dù shot có nhân vật này.")
        elif state == "present":
            result.unexpected.append({"code": "UNEXPECTED_CHARACTER_PRESENT", "character": person.code,
                                      "severity": "major"})
            result.review = True
            result.issues.append(f"{person.name} xuất hiện trong khung nhưng không có trong danh sách nhân vật của shot.")
        if not person.in_cast and state != "present":
            continue
        for item in person.rules:
            if not isinstance(item, Applied):
                rule_id, reason = item
                result.rules.append({"rule_id": rule_id, "character": person.code, "status": "not_applicable",
                                     "reason": reason, "frame_asset_id": frame_asset_id, "timestamp_s": timestamp_s})
                continue
            rule = item.rule
            calls: list[_Call] = []
            for index, desc in enumerate(descs):
                if index > 0 and rule.severity != "critical":
                    break
                decided = _decide(item, desc)
                if decided is None:
                    key = observed_key(item.expected.path) or ""
                    seen = str((desc or {}).get(key, ""))
                    decided = _Call(compared.get((str(index), person.code, rule.rule_id), "uncertain"), seen)
                if decided.status == "fail" and not decided.seen.strip():
                    decided = _Call("uncertain", "")
                calls.append(decided)
            statuses = {c.status for c in calls}
            status = calls[0].status if len(statuses) == 1 else "uncertain"
            regions = sorted(set((descs[0] or {}).get("regions_seen") or []))
            entry = {
                "rule_id": rule.rule_id, "character": person.code, "category": rule.category,
                "severity": rule.severity, "status": status, "seen": calls[0].seen,
                "regions_seen": regions, "timing_note": _timing_note(person, item, status),
                "frame_asset_id": frame_asset_id, "timestamp_s": timestamp_s, "model_id": model_id,
                "references_sent": [], "coverage": person.coverage,
                "calls": [c.status for c in calls], "unconfirmed": rule.category not in RELIABLE_CATEGORIES,
            }
            result.rules.append(entry)
            # Named by what the rule covers, not its id ("Tóc của Conan", not CONAN_HAIR_COLOR): the
            # id stays in the structured entry above for the DNA screen.
            label = f"{RULE_CATEGORY_WORDS.get(rule.category, rule.category)} của {person.name}"
            sentence = label[:1].upper() + label[1:]
            if status == "fail" and rule.severity in ("critical", "major"):
                result.review = True
                result.issues.append(f"{sentence} khác DNA — model thấy: {calls[0].seen} (chưa chắc chắn)."
                                     if entry["unconfirmed"] else f"{sentence} khác DNA — model thấy: {calls[0].seen}.")
            elif status == "fail":
                result.warnings.append(f"{sentence} hơi khác DNA — model thấy: {calls[0].seen}.")
            elif status == "uncertain" and rule.severity == "critical":
                result.review = True
                result.needs_a_look.append(label)
    rest = [r for r in matched[0][1] if _present(r.get("present")) == "present"] if matched else []
    # A person the model could not name while a cast member is not clearly seen is most likely that
    # cast member (live pilot 2026-10-31: Daiki "unclear" and one "unknown" person).
    unresolved = sum(1 for p in result.presence if p["observed"] != "present" and p["planned"] == "in_frame")
    for item in rest:
        name = str(item.get("name") or "unknown")
        if plan_.allow_extras and name.casefold() in ("extra", "extras", "unknown"):
            continue
        if unresolved and name.casefold() == "unknown":
            unresolved -= 1
            continue
        result.unexpected.append({"code": "UNEXPECTED_PERSON_PRESENT", "description": name, "severity": "major"})
        result.review = True
        result.issues.append(f"Có người không có trong kịch bản xuất hiện trong khung ({name}).")
    return result
