"""Continuity rules of a character: proposals, applicability and prompt lines (spec 9.1–9.2; step 1D).

- **Proposals:** one rule per critical identity path, per signature prop and per approved outfit
  field, built from approved values only. Colour values get a stage-B vocabulary (the QC reliability
  pilot compared blind descriptions with approved words in code: ``navy`` required, ``royal blue``
  rejected); other values are compared as text. The operator approves each rule.
- **Applicability:** a rule is ``not_applicable`` only from its outfit, its conditions or the story
  state of its prop (stored, handed over, destroyed); the state that moves a prop on the owner moves
  the expectation with it (spec 9.1).
- **Prompt lines:** ``Avoid:`` from the rejected words and forbidden placements of the critical and
  major rules whose regions are planned; ``Keep:`` only for what the block does not already say
  (an explicit ``prompt_keep``, a signature prop the shot's prop states do not name), because the
  region parts already write every approved value.

Pure: no database, no provider.
"""
from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import ValidationError

from muse_orchestrator.services.character_dna import (
    MAX_HISTORY,
    AttributeEquals,
    CharacterDnaV2,
    DnaEditError,
    PropAbsent,
    PropAt,
    Rule,
    approved_values,
)

# A full-body view shows the body regions too (not the face and hair, which are small there).
_FULL_BODY = ("upper_body", "lower_body", "left_wrist", "right_wrist", "left_hand", "right_hand", "feet")
# Colour words, longest first so "dark brown" is found before "brown"; each maps to its base hue.
_COLOURS: tuple[tuple[str, str], ...] = tuple(sorted({
    "jet black": "black", "black": "black", "white": "white", "grey": "grey", "gray": "grey", "silver": "silver",
    "red": "red", "crimson": "red", "pink": "pink", "orange": "orange", "yellow": "yellow", "gold": "gold",
    "beige": "beige", "cream": "cream", "dark brown": "brown", "brown": "brown", "chestnut": "brown",
    "blond": "blond", "blonde": "blond", "green": "green", "moss green": "green", "olive": "green",
    "teal": "teal", "navy": "navy", "blue": "blue", "light blue": "blue", "purple": "purple", "violet": "purple",
    # Compounds read as one colour: "navy blue" is navy, not navy and blue.
    "navy blue": "navy", "royal blue": "blue", "sky blue": "blue", "dark blue": "blue", "bright blue": "blue",
    "light grey": "grey", "light gray": "grey", "dark grey": "grey", "dark gray": "grey", "dark green": "green",
    "pastel pink": "pink", "bright red": "red", "dark red": "red",
}.items(), key=lambda kv: -len(kv[0])))
_SYNONYMS = {"grey": ["grey", "gray"], "blond": ["blond", "blonde"], "brown": ["brown", "chestnut"],
             "purple": ["purple", "violet"]}
# Shades a description must not name when the approved word is the key (pilot: navy vs royal blue,
# grey vs blue-grey, black vs dark brown). The operator edits a proposed rule's vocabulary.
CONFUSIONS: dict[str, list[str]] = {
    "black": ["brown"],
    "navy": ["royal blue", "light blue", "bright blue", "sky blue"],
    "grey": ["blue"],
    "brown": ["black", "blond"],
    "blue": ["brown", "green"],
}
# Paths whose value is a colour statement: the only ones a vocabulary decides (a style or a face
# that happens to name a colour is compared as text).
COLOUR_PATHS = ("hair.color", "face.eyes.color", "physical.skin_tone")
_OUTFIT_FIELDS = {  # field -> (severity, visible regions)
    "outerwear": ("major", ["upper_body"]), "upper": ("major", ["upper_body"]),
    "lower": ("minor", ["lower_body"]), "footwear": ("minor", ["feet"]),
}
_ANCHOR_REGIONS: dict[str, list[str]] = {
    "face": ["face"], "head": ["hair_front", "hair_side", "hair_back"], "neck": ["upper_body"],
    "chest": ["upper_body"], "waist": ["upper_body", "lower_body"], "back": ["upper_body"],
    "pocket": ["upper_body", "lower_body"], "hand": ["left_hand", "right_hand"],
}


def expand_regions(regions: Iterable[str]) -> set[str]:
    found = set(regions)
    if "full_body" in found:
        found |= set(_FULL_BODY)
    return found


# --- vocabulary ---------------------------------------------------------------------------------

def _norm(text: str) -> str:
    """Lower case, every character but letters and digits read as a space ("brown," is "brown")."""
    return " ".join(re.sub(r"[\W_]+", " ", str(text or "").lower()).split())


def colour_terms(value: str) -> list[tuple[str, str]]:
    """``(term, base hue)`` of the colour words in ``value``, in order of appearance."""
    text = f" {_norm(value)} "
    found: list[tuple[int, str, str]] = []
    for term, base in _COLOURS:
        for match in re.finditer(rf"(?<=\s){re.escape(term)}(?=\s)", text):
            if not any(start <= match.start() < start + len(t) for start, t, _b in found):
                found.append((match.start(), term, base))
    return [(term, base) for _start, term, base in sorted(found)]


def vocabulary(value: str) -> tuple[list[list[str]], list[str]]:
    """``(accept groups, reject words)`` for a colour value; empty when it names no colour."""
    accept: list[list[str]] = []
    reject: list[str] = []
    for _term, base in colour_terms(value):
        group = _SYNONYMS.get(base, [base])
        if group not in accept:
            accept.append(group)
        reject += [w for w in CONFUSIONS.get(base, []) if w not in reject]
    words = {w for g in accept for w in g}
    return accept, [w for w in reject if w not in words]


def vocabulary_status(predicate: AttributeEquals, seen: str) -> str:
    """``pass`` when every ``accept`` group has a word and no ``reject`` word appears; ``fail`` on a
    rejected word or a colour outside the accepted ones; ``uncertain`` when a group is only missing
    (the description left that part out: "white shirt" for "white shirt, red bow tie" seen from the
    side, live pilot 2026-10-31). A fail needs a contradiction (spec 9.2)."""
    text = f" {_norm(seen)} "
    has = lambda word: re.search(rf"(?<=\s){re.escape(_norm(word))}(?=\s)", text) is not None  # noqa: E731
    if any(has(w) for w in predicate.reject):
        return "fail"
    if all(any(has(w) for w in group) for group in predicate.accept):
        return "pass"
    accepted = {_norm(w) for group in predicate.accept for w in group}
    bases = {base for term, base in _COLOURS if _norm(term) in accepted}
    foreign = [term for term, base in colour_terms(seen) if _norm(term) not in accepted and base not in bases]
    return "fail" if foreign else "uncertain"


# --- proposals ----------------------------------------------------------------------------------

def rule_prefix(profile: CharacterDnaV2, code: str) -> str:
    name = profile.identity.canonical_name or code.removeprefix("char_")
    word = re.split(r"[^A-Za-z0-9]+", name.strip())[0] if name.strip() else code
    return re.sub(r"[^A-Z0-9]", "", word.upper())[:24] or "CHAR"


def _attribute_rule(rule_id: str, category: str, severity: str, path: str, value: Any, regions: list[str],
                    outfit_id: str | None = None, extra_paths: Sequence[str] = ()) -> Rule:
    colour = path in COLOUR_PATHS or path.startswith("outfits.")
    accept, reject = vocabulary(value) if colour and isinstance(value, str) else ([], [])
    return Rule.model_validate({
        "rule_id": rule_id, "category": category, "severity": severity,
        "source_paths": [path, *extra_paths], "visible_when": regions,
        "applies_when": {"outfit_ids": [outfit_id] if outfit_id else None, "conditions": []},
        "expected": {"type": "attribute_equals", "path": path, "accept": accept, "reject": reject},
        "status": "proposed",
    })


def _strand_side_rule(prefix: str, strands: str) -> Rule | None:
    """A side rule for signature strands that name one of the character's sides (Conan's cowlick on
    his own left): the side is judged by the blind description like a prop's side, since the shape
    comparison missed a mirrored cowlick (shape-check experiment, 2026-10-31)."""
    sides = {s for s in ("left", "right") if re.search(rf"\b{s}\b", strands, re.I)}
    if len(sides) != 1:
        return None
    side = sides.pop()
    other = "right" if side == "left" else "left"
    name = "COWLICK" if re.search(r"\bcowlick\b", strands, re.I) else "STRAND"
    return Rule.model_validate({
        "rule_id": f"{prefix}_{name}_SIDE", "category": "hair", "severity": "major",
        "source_paths": ["hair.signature_strands"], "visible_when": ["hair_front", "hair_side", "hair_back"],
        "expected": {"type": "attribute_equals", "path": "hair.signature_strands", "accept": [[side]], "reject": [other]},
        "prompt_keep": strands, "prompt_avoid": re.sub(rf"\b{side}\b", other, strands, flags=re.I),
        "status": "proposed",
    })


def proposed_rules(profile: CharacterDnaV2, code: str) -> list[Rule]:
    """Rules for the approved critical paths, signature props and outfit fields that have none yet."""
    a = approved_values(profile)
    p = rule_prefix(profile, code)
    rules: list[Rule] = []
    plan: list[tuple[str, str, str, str, list[str]]] = [
        (f"{p}_FACE", "identity", "major", "face.signature", ["face"]),
        (f"{p}_EYE_COLOR", "identity", "minor", "face.eyes.color", ["face", "face_eyes"]),
        (f"{p}_HAIR_COLOR", "hair", "major", "hair.color", ["hair_front", "hair_side", "hair_back"]),
        (f"{p}_HAIR_STYLE", "hair", "major", "hair.style", ["hair_front", "hair_side", "hair_back"]),
    ]
    for rule_id, category, severity, path, regions in plan:
        if path in a:
            rules.append(_attribute_rule(rule_id, category, severity, path, a[path], regions))
    strands = a.get("hair.signature_strands")
    side_rule = _strand_side_rule(p, "; ".join(strands) if isinstance(strands, list) else str(strands or ""))
    if side_rule is not None:
        rules.append(side_rule)
    if "physical.head_to_body" in a:
        extra = [x for x in ("physical.body_type",) if x in a]
        rules.append(_attribute_rule(f"{p}_SCALE", "proportion", "critical", "physical.head_to_body",
                                     a["physical.head_to_body"], ["full_body"], extra_paths=extra))
    for prop in profile.signature_props:
        if f"signature_props.{prop.id}" not in a:
            continue
        anchor = prop.default_anchor
        if anchor.body_part == "wrist" and anchor.side in ("left", "right"):
            regions = ["left_wrist", "right_wrist"]
        else:
            regions = _ANCHOR_REGIONS.get(anchor.body_part, ["full_body"])
        forbidden: list[dict[str, Any]] = []
        if anchor.side in ("left", "right"):
            other = "right" if anchor.side == "left" else "left"
            forbidden.append({"type": "prop_at", "prop_id": prop.id, "body_part": anchor.body_part, "side": other})
        if anchor.body_part == "wrist" and anchor.side in ("left", "right"):
            forbidden.append({"type": "prop_absent", "prop_id": prop.id, "region": f"{anchor.side}_wrist"})
        elif anchor.body_part in ("face", "head"):
            forbidden.append({"type": "prop_absent", "prop_id": prop.id, "region": regions[0]})
        rules.append(Rule.model_validate({
            "rule_id": f"{p}_{prop.id.upper()}"[:64], "category": "signature_prop", "severity": "critical",
            "source_paths": [f"signature_props.{prop.id}"], "visible_when": regions,
            "applies_when": {"outfit_ids": prop.outfit_ids if prop.ownership == "outfit" else None, "conditions": []},
            "expected": {"type": "prop_at", "prop_id": prop.id, "body_part": anchor.body_part, "side": anchor.side},
            "forbidden": forbidden, "status": "proposed",
        }))
    for outfit in profile.outfits:
        for name, (severity, regions) in _OUTFIT_FIELDS.items():
            path = f"outfits.{outfit.id}.{name}"
            if a.get(path):
                rules.append(_attribute_rule(f"{p}_{outfit.id.upper()}_{name.upper()}"[:64], "outfit", severity,
                                             path, a[path], regions, outfit_id=outfit.id))
    existing = {r.rule_id for r in profile.rules}
    return [r for r in rules if r.rule_id not in existing]


# --- edits (the operator approves; an operator-written rule is approved, as a typed field is) -----

def _with_rules(profile: CharacterDnaV2, rules: list[dict[str, Any]], now: str) -> CharacterDnaV2:
    """The profile with ``rules``: each added, changed or removed rule enters the history (its status
    only, to keep the profile small) and any change bumps the profile version, since rules reach
    the prompts."""
    data = profile.model_dump(mode="json")
    before = {r["rule_id"]: r for r in data["rules"]}
    after = {r.get("rule_id"): r for r in rules}
    changed = [i for i in {*before, *after} if before.get(i) != after.get(i)]
    for rule_id in sorted(changed, key=str):
        old, new = before.get(rule_id), after.get(rule_id)
        data["history"].append({"path": f"rules.{rule_id}"[:200], "before": old["status"] if old else None,
                                "after": new.get("status") if new else None,
                                "status": (new.get("status") if new else "missing") or "missing", "at": now})
    data["history"] = data["history"][-MAX_HISTORY:]
    data["rules"] = rules
    if changed:
        data["versions"]["profile"] = profile.versions.profile + 1
    try:
        return CharacterDnaV2.model_validate(data)
    except ValidationError as exc:
        raise DnaEditError(str(exc.errors()[0].get("msg", exc))) from exc


def add_proposed_rules(profile: CharacterDnaV2, code: str, *, now: str) -> CharacterDnaV2:
    rules = [r.model_dump(mode="json") for r in profile.rules]
    return _with_rules(profile, rules + [r.model_dump(mode="json") for r in proposed_rules(profile, code)], now)


def put_rules(profile: CharacterDnaV2, new: Sequence[Mapping[str, Any]], *, now: str) -> CharacterDnaV2:
    """Add or replace rules by id; written by the operator, so approved."""
    rules = {r.rule_id: r.model_dump(mode="json") for r in profile.rules}
    for item in new:
        rules[str(item.get("rule_id"))] = {**item, "status": "approved"}
    return _with_rules(profile, list(rules.values()), now)


def _known(profile: CharacterDnaV2, rule_ids: Sequence[str]) -> None:
    unknown = [i for i in rule_ids if i not in {r.rule_id for r in profile.rules}]
    if unknown:
        raise DnaEditError(f"unknown rule '{unknown[0]}'")


def approve_rules(profile: CharacterDnaV2, rule_ids: Sequence[str], *, now: str) -> CharacterDnaV2:
    _known(profile, rule_ids)
    wanted = set(rule_ids)
    return _with_rules(profile, [{**r.model_dump(mode="json"), **({"status": "approved"} if r.rule_id in wanted else {})}
                                 for r in profile.rules], now)


def delete_rules(profile: CharacterDnaV2, rule_ids: Sequence[str], *, now: str) -> CharacterDnaV2:
    _known(profile, rule_ids)
    return _with_rules(profile, [r.model_dump(mode="json") for r in profile.rules if r.rule_id not in set(rule_ids)], now)


# --- applicability (spec 9.2: not_applicable only from conditions, outfit or shot state) ---------

@dataclass(frozen=True)
class PropPlace:
    """Where a character's own signature prop is in this image: at its ``default`` anchor, moved on
    the owner by the story ``state``, or ``gone`` (stored, handed over, destroyed, place unknown)."""

    kind: Literal["default", "state", "gone"]
    body_part: str | None = None
    side: str | None = None
    reason: str = ""


@dataclass(frozen=True)
class RuleScope:
    """One character in one image: what the story says, never what the image shows."""

    outfit_id: str | None
    props: Mapping[str, PropPlace] = field(default_factory=dict)
    weather: str = ""
    continuity: str = ""
    action: str = ""


@dataclass(frozen=True)
class Applied:
    rule: Rule
    # The prop expectation after the story state moved it (spec 9.1); else the rule's own.
    expected: Any
    forbidden: list[Any]
    # Where the expectation can be seen: the rule's regions, or the moved prop's.
    visible_when: tuple[str, ...] = ()

    @property
    def regions(self) -> tuple[str, ...]:
        return self.visible_when or tuple(self.rule.visible_when)


def _says(text: str, words: str) -> bool:
    """Whether ``text`` names ``words`` as whole words ("rain" is not in "terrain", "sit" not in "visit")."""
    return re.search(rf"(?<!\S){re.escape(_norm(words))}(?!\S)", _norm(text)) is not None


def _condition_holds(condition: Any, scope: RuleScope) -> bool:
    if condition.type == "weather":
        return _says(scope.weather, condition.equals)
    if condition.type == "action":
        return _says(scope.action, condition.keyword)
    clauses = re.split(r"[;\n]", scope.continuity)
    return any(_says(c, condition.subject) and _says(c, condition.state) for c in clauses)


def _rule_outfits(rule: Rule) -> list[str] | None:
    if rule.applies_when.outfit_ids is not None:
        return list(rule.applies_when.outfit_ids)
    ids = {p.split(".")[1] for p in rule.source_paths if p.startswith("outfits.") and p.count(".") >= 2}
    return sorted(ids) or None


def apply_rule(rule: Rule, scope: RuleScope) -> Applied | str:
    """The rule as it applies to this character in this image, or why it does not apply."""
    outfits = _rule_outfits(rule)
    if outfits is not None:
        if scope.outfit_id is None:
            return "the character's outfit in this shot is not known"
        if scope.outfit_id not in outfits:
            return f"the character wears '{scope.outfit_id}' here"
    unmet = [c for c in rule.applies_when.conditions if not _condition_holds(c, scope)]
    if unmet:
        return "a condition of the rule does not hold in this shot"
    expected, forbidden = rule.expected, list(rule.forbidden)
    if isinstance(expected, (PropAt, PropAbsent)):
        place = scope.props.get(expected.prop_id, PropPlace("default"))
        if place.kind == "gone":
            return place.reason or "the story state takes the prop away"
        if isinstance(expected, PropAt) and place.kind == "state" and (
            place.body_part, place.side) != (expected.body_part, expected.side):
            if place.body_part in ("pocket", "back", "waist"):
                return "the prop is carried out of sight in this shot"
            # A hand-off may not say which hand: then either side holds it ("none").
            side = place.side if place.side in ("left", "right", "center", "none") else "none"
            expected = PropAt(type="prop_at", prop_id=expected.prop_id, body_part=place.body_part, side=side)
            return Applied(rule, expected, [], tuple(moved_regions(place.body_part, side)))
    return Applied(rule, expected, forbidden)


def moved_regions(body_part: str | None, side: str | None) -> list[str]:
    """The regions that show a prop at ``body_part`` on ``side`` (the character's own sides)."""
    if body_part in ("wrist", "hand"):
        sides = [side] if side in ("left", "right") else ["left", "right"]
        return [f"{s}_{body_part}" for s in sides]
    return _ANCHOR_REGIONS.get(body_part or "", ["full_body"])


# --- prompt lines (spec 8.5) --------------------------------------------------------------------

def _phrase(path: str, value: Any) -> str:
    if path == "hair.color":
        return f"{value} hair"
    if path == "face.eyes.color":
        return f"{value} eyes"
    if path == "physical.head_to_body" and isinstance(value, (int, float)):
        return f"about {value:g} heads tall"
    return str(value)


def _prop_phrase(profile: CharacterDnaV2, predicate: PropAt) -> str:
    prop = next((p for p in profile.signature_props if p.id == predicate.prop_id), None)
    what = (prop.description if prop and prop.description else predicate.prop_id.replace("_", " "))
    if predicate.side in ("left", "right"):
        return f"{what} on the {predicate.side} {predicate.body_part} (the character's own {predicate.side})"
    return f"{what} on the {predicate.body_part}" if predicate.body_part != "none" else what


def _avoid(profile: CharacterDnaV2, a: Mapping[str, Any], applied: Applied) -> list[str]:
    if applied.rule.prompt_avoid:
        return [applied.rule.prompt_avoid]
    out: list[str] = []
    expected = applied.expected
    if isinstance(expected, AttributeEquals) and expected.reject and expected.path in a:
        value = a[expected.path]
        terms = colour_terms(value) if isinstance(value, str) else []
        for word in expected.reject[:2]:
            if expected.path in ("hair.color", "face.eyes.color"):
                out.append(_phrase(expected.path, word))
            elif terms:
                out.append(re.sub(re.escape(terms[0][0]), word, _norm(value), count=1))
    for predicate in applied.forbidden:
        if isinstance(predicate, PropAt):
            out.append(_prop_phrase(profile, predicate))
    return out


def prompt_lines(
    profile: CharacterDnaV2, rules: Sequence[Applied], planned: Iterable[str], *, named_props: Iterable[str] = (),
) -> tuple[str, str]:
    """``(Keep line, Avoid line)`` of the applicable approved critical and major rules whose regions
    are planned. ``named_props`` are signature prop ids the block already states (held props)."""
    a = approved_values(profile)
    regions = expand_regions(planned)
    named = set(named_props)
    keep: list[str] = []
    avoid: list[str] = []
    for applied in sorted(rules, key=lambda x: ("critical", "major").index(x.rule.severity)
                          if x.rule.severity in ("critical", "major") else 2):
        rule = applied.rule
        if rule.status != "approved" or rule.severity == "minor" or not set(applied.regions) & regions:
            continue
        if rule.prompt_keep:
            keep.append(rule.prompt_keep)
        elif isinstance(applied.expected, PropAt) and applied.expected.prop_id not in named:
            keep.append(_prop_phrase(profile, applied.expected))
        avoid += [x for x in _avoid(profile, a, applied) if x not in avoid]
    return ("Keep: " + "; ".join(dict.fromkeys(keep)) if keep else "",
            "Avoid: " + "; ".join(avoid) if avoid else "")


def approved_rules(profile: CharacterDnaV2) -> list[Rule]:
    return [r for r in profile.rules if r.status == "approved"]
