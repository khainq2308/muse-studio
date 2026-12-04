"""Character DNA version 2: a structured, sourced profile per character (step 1A).

docs/CHARACTER_DNA_SPEC.md is the specification. The profile lives in a character's Story Bible
entry as ``mutable_attributes.dna`` with ``schema_version: 2``; version 1 (seven free-text fields) is
kept under ``mutable_attributes.dna_v1`` after an upgrade. In step 1A a version-2 profile reaches no
prompt: prompts keep reading the entry's ``immutable_traits`` until the character passes readiness
(13.1), which needs the reference sheets of step 1C and the rules of step 1D. Everything here is
pure: no database, no clock (callers pass ``now``).
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from typing_extensions import TypeAliasType

SCHEMA_VERSION = 2
MAX_HISTORY = 50
FieldStatus = Literal["missing", "proposed", "approved", "conflict"]
SourceType = Literal["operator", "canonical", "script", "wiki", "ai"]
# Lower number wins (spec 5.2): a lower-precedence source never overwrites a higher one.
SOURCE_PRECEDENCE: dict[str, int] = {"operator": 1, "canonical": 2, "script": 3, "wiki": 4, "ai": 5}
BODY_PARTS = ("face", "head", "neck", "chest", "wrist", "hand", "waist", "back", "pocket", "none")
SIDES = ("left", "right", "center", "none")
# What a rule covers, as messages name it to the user instead of the rule id.
RULE_CATEGORY_WORDS = {
    "identity": "khuôn mặt", "hair": "tóc", "proportion": "tỷ lệ cơ thể", "outfit": "trang phục",
    "signature_prop": "đạo cụ đặc trưng",
}

Text = Annotated[str, Field(max_length=600)]
ShortText = Annotated[str, Field(max_length=200)]
Ident = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-z0-9_]+$")]
# Any JSON value (a field's old or new value, an alternative, the sheet check's result). Named and
# recursive so the API contract stays typed instead of an untyped `{}` in OpenAPI.
DnaJsonValue = TypeAliasType(
    "DnaJsonValue",
    str | int | float | bool | None | list["DnaJsonValue"] | dict[str, "DnaJsonValue"],
)


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Identity(_Strict):
    canonical_name: Text = ""
    aliases: list[ShortText] = Field(default_factory=list, max_length=10)
    story_age: int | None = Field(default=None, ge=0, le=200)
    visual_age: int | None = Field(default=None, ge=0, le=200)
    gender: ShortText = ""
    role: Literal["main", "supporting", "antagonist", "extra", ""] = ""
    summary: Text = ""
    canonical_version: Text = ""


class HeightRelation(_Strict):
    relative_to: Annotated[str, Field(min_length=1, max_length=128)]
    ratio: float | None = Field(default=None, gt=0, le=5)
    anchor: Text = ""


class Physical(_Strict):
    height_cm: float | None = Field(default=None, gt=30, le=300)
    head_to_body: float | None = Field(default=None, ge=2.0, le=9.0)
    height_relations: list[HeightRelation] = Field(default_factory=list, max_length=20)
    body_type: Text = ""
    shoulders: Text = ""
    limbs: Text = ""
    skin_tone: Text = ""
    posture: Text = ""

    @field_validator("height_relations")
    @classmethod
    def _unique_relations(cls, value: list[HeightRelation]) -> list[HeightRelation]:
        codes = [r.relative_to for r in value]
        if len(codes) != len(set(codes)):
            raise ValueError("height_relations has the same character twice")
        return value


class Eyes(_Strict):
    shape: Text = ""
    color: ShortText = ""


class Face(_Strict):
    signature: Text = ""
    eyes: Eyes = Field(default_factory=Eyes)
    brows: Text | None = None
    nose: Text | None = None
    mouth: Text | None = None
    jaw_chin: Text | None = None
    ears: Text | None = None
    marks: list[ShortText] = Field(default_factory=list, max_length=10)


class HairViews(_Strict):
    front: Text | None = None
    three_quarter: Text | None = None
    profile: Text | None = None
    back: Text | None = None


class Hair(_Strict):
    color: ShortText = ""
    length: ShortText = ""
    style: Text = ""
    texture: ShortText = ""
    bangs: ShortText = ""
    signature_strands: list[ShortText] = Field(default_factory=list, max_length=10)
    views: HairViews = Field(default_factory=HairViews)


class Personality(_Strict):
    core_traits: list[ShortText] = Field(default_factory=list, max_length=10)
    temperament: ShortText = ""


class Expression(_Strict):
    eyes: ShortText = ""
    brows: ShortText = ""
    mouth: ShortText = ""
    intensity: Literal["low", "medium", "high", ""] = ""


class Movement(_Strict):
    posture: ShortText = ""
    walk: ShortText = ""
    gestures: list[ShortText] = Field(default_factory=list, max_length=10)


class Performance(_Strict):
    expression_baseline: Text = ""
    expressions: dict[Ident, Expression] = Field(default_factory=dict, max_length=20)
    movement: Movement = Field(default_factory=Movement)
    acting: Text = ""


class WeatherCondition(_Strict):
    type: Literal["weather"]
    equals: ShortText


class EventCondition(_Strict):
    type: Literal["event"]
    subject: ShortText
    state: ShortText


class ActionCondition(_Strict):
    type: Literal["action"]
    keyword: ShortText


Condition = Annotated[WeatherCondition | EventCondition | ActionCondition, Field(discriminator="type")]


class Variation(_Strict):
    when: Condition
    change: Text


class Outfit(_Strict):
    id: Ident
    name: ShortText = ""
    version: int = Field(default=1, ge=1)
    signature: bool = False
    upper: Text = ""
    outerwear: Text = ""
    lower: Text = ""
    footwear: Text = ""
    palette: list[ShortText] = Field(default_factory=list, max_length=12)
    back_view: Text | None = None
    details: list[Text] = Field(default_factory=list, max_length=12)
    variations: list[Variation] = Field(default_factory=list, max_length=12)


class Anchor(_Strict):
    body_part: Literal["face", "head", "neck", "chest", "wrist", "hand", "waist", "back", "pocket", "none"]
    side: Literal["left", "right", "center", "none"]


class SignatureProp(_Strict):
    id: Ident
    prop_code: Annotated[str, Field(min_length=1, max_length=128)] | None = None
    description: Text = ""
    ownership: Literal["always_owned", "outfit"]
    default_anchor: Anchor
    outfit_ids: list[Ident] | None = None
    version: int = Field(default=1, ge=1)

    @model_validator(mode="after")
    def _outfit_owned_needs_outfits(self) -> "SignatureProp":
        if self.ownership == "outfit" and not self.outfit_ids:
            raise ValueError(f"signature prop '{self.id}' is owned by outfit but lists no outfit_ids")
        if self.prop_code is None and not self.description.strip():
            raise ValueError(f"signature prop '{self.id}' needs a prop_code or a description")
        return self


class Source(_Strict):
    type: SourceType
    channel: Literal["studio", "prompt", "script_edit"] | None = None
    quote: Annotated[str, Field(max_length=2000)] = ""
    url: Annotated[str, Field(max_length=500)] | None = None
    asset_id: Annotated[str, Field(max_length=64)] | None = None
    revision_id: Annotated[str, Field(max_length=64)] | None = None
    line: int | None = Field(default=None, ge=1)
    model_id: Annotated[str, Field(max_length=128)] | None = None
    note: Text = ""
    # When the statement was made: only from a stored record, else null (spec 5.2).
    stated_at: Annotated[str, Field(max_length=40)] | None = None
    # When it entered MuseStudio: required.
    captured_at: Annotated[str, Field(min_length=10, max_length=40)]
    captured_from: Text = ""

    @model_validator(mode="after")
    def _required_by_type(self) -> "Source":
        needs = {"operator": ("channel",), "wiki": ("url",), "canonical": ("asset_id",), "script": ("revision_id",)}
        for name in needs.get(self.type, ()):
            if not getattr(self, name):
                raise ValueError(f"a {self.type} source needs '{name}'")
        return self


class Alternative(_Strict):
    value: DnaJsonValue
    source_id: Annotated[str, Field(min_length=1, max_length=64)]


class ProvenanceRecord(_Strict):
    status: FieldStatus
    source_id: Annotated[str, Field(min_length=1, max_length=64)] | None = None
    quote: Annotated[str, Field(max_length=1000)] = ""
    alternatives: list[Alternative] = Field(default_factory=list, max_length=10)
    proposed_at: Annotated[str, Field(max_length=40)] | None = None
    approved_at: Annotated[str, Field(max_length=40)] | None = None
    note: Text = ""


class HistoryItem(_Strict):
    path: Annotated[str, Field(max_length=200)]
    before: DnaJsonValue = None
    after: DnaJsonValue = None
    status: FieldStatus
    source_id: Annotated[str, Field(max_length=64)] | None = None
    at: Annotated[str, Field(max_length=40)]


class Versions(_Strict):
    profile: int = Field(default=1, ge=1)
    visual: int = Field(default=1, ge=1)
    canonical_revision: int = Field(default=0, ge=0)


class Fingerprints(_Strict):
    visual: str | None = None
    outfits: dict[Ident, str | None] = Field(default_factory=dict)


ReferenceKind = Literal["canonical", "face_sheet", "turnaround", "group", "prop_sheet", "legacy"]
ReferenceStatus = Literal["candidate", "approved", "rejected", "needs_revalidation"]
# Face-sheet panels are named by the anatomical side of the face they show (D46).
FacePanel = Literal["front", "left_three_quarter", "right_three_quarter", "left_profile", "right_profile"]


class Reference(_Strict):
    """A typed reference image of the character (spec 6.2). ``legacy`` is a version-1 reference not yet
    classified; it exists only while the entry migrates (14.3)."""

    asset_id: Annotated[str, Field(min_length=1, max_length=64)]
    kind: ReferenceKind
    status: ReferenceStatus
    outfit_id: Ident | None = None          # turnaround: the outfit it shows
    prop_id: Ident | None = None            # prop_sheet: the signature prop it shows
    panels: list[FacePanel] | None = None   # face_sheet: the views it shows
    members: list[Annotated[str, Field(min_length=1, max_length=128)]] | None = None  # group
    # Inputs the sheet was approved against (spec 7); legacy items carry none and are never outdated.
    fingerprint: Annotated[str, Field(max_length=80)] | None = None
    created_at: Annotated[str, Field(max_length=40)]
    approved_at: Annotated[str, Field(max_length=40)] | None = None
    # Blind description of the image by the vision model (sheet check stage A, spec 6.5, 9.5).
    description: dict[Annotated[str, Field(max_length=40)], Annotated[str, Field(max_length=300)]] | None = None
    # The sheet check's advisory result: {checked_at, model_id, disagreements[], error?} (D21: unconfirmed).
    check: dict[str, DnaJsonValue] | None = None

    @model_validator(mode="after")
    def _fields_of_kind(self) -> "Reference":
        if self.kind == "turnaround" and not self.outfit_id:
            raise ValueError(f"turnaround {self.asset_id} names no outfit")
        if self.kind == "prop_sheet" and not self.prop_id:
            raise ValueError(f"prop sheet {self.asset_id} names no signature prop")
        if self.kind == "group" and len(self.members or []) < 2:
            raise ValueError(f"group sheet {self.asset_id} needs two or more members")
        if self.kind == "legacy" and self.fingerprint is not None:
            raise ValueError("a legacy reference carries no fingerprint")
        return self


# --- rules (spec 9.1, step 1D) -------------------------------------------------------------------

# The planned and seen regions of a character (``services/shot_state.py`` REGIONS, same order).
RuleRegion = Literal[
    "face", "face_eyes", "face_mouth", "hair_front", "hair_side", "hair_back", "upper_body",
    "lower_body", "left_wrist", "right_wrist", "left_hand", "right_hand", "feet", "full_body",
]
RULE_REGIONS: tuple[str, ...] = RuleRegion.__args__  # type: ignore[attr-defined]
# Paths whose approved value every ready character covers with an approved rule (spec 9.1).
CRITICAL_RULE_PATHS = ("face.signature", "face.eyes.color", "hair.color", "hair.style", "physical.head_to_body")
# What the blind description reports for a field path (rule checks, stage A): a path outside this
# table cannot be checked by vision.
OBSERVED: dict[str, str] = {
    "hair.color": "hair_color", "hair.length": "hair_length", "hair.style": "hair_style",
    "hair.signature_strands": "hair_strands",
    "face.eyes.color": "eye_color", "face.eyes.shape": "eye_shape", "face.signature": "face",
    "physical.skin_tone": "skin_tone", "physical.head_to_body": "build", "physical.body_type": "build",
    "outfits.*.upper": "top", "outfits.*.outerwear": "outer_layer", "outfits.*.lower": "bottom",
    "outfits.*.footwear": "footwear",
}
Word = Annotated[str, Field(min_length=1, max_length=40)]


def observed_key(path: str) -> str | None:
    """The description key that reports ``path`` (``outfits.<id>.upper`` -> ``top``), else None."""
    parts = path.split(".")
    if len(parts) == 3 and parts[0] == "outfits":
        return OBSERVED.get(f"outfits.*.{parts[2]}")
    return OBSERVED.get(path)


class AttributeEquals(_Strict):
    type: Literal["attribute_equals"]
    path: Annotated[str, Field(min_length=1, max_length=200)]
    # Stage B vocabulary (QC reliability pilot): the described text passes when every ``accept`` group
    # has one of its words and no ``reject`` word appears. Without one, a text comparison decides.
    accept: list[list[Word]] = Field(default_factory=list, max_length=6)
    reject: list[Word] = Field(default_factory=list, max_length=12)


class PropAt(_Strict):
    type: Literal["prop_at"]
    prop_id: Ident
    body_part: Literal["face", "head", "neck", "chest", "wrist", "hand", "waist", "back", "pocket", "none"]
    side: Literal["left", "right", "center", "none"]


class PropAbsent(_Strict):
    type: Literal["prop_absent"]
    prop_id: Ident
    region: RuleRegion


class ProportionPredicate(_Strict):
    type: Literal["proportion"]
    relative_to: Annotated[str, Field(min_length=1, max_length=128)]
    ratio: float = Field(gt=0, le=5)
    tolerance: float = Field(default=0.1, ge=0, le=1)


Predicate = Annotated[AttributeEquals | PropAt | PropAbsent | ProportionPredicate, Field(discriminator="type")]


class AppliesWhen(_Strict):
    outfit_ids: list[Ident] | None = None
    conditions: list[Condition] = Field(default_factory=list, max_length=6)


class Rule(_Strict):
    rule_id: Annotated[str, Field(pattern=r"^[A-Z0-9_]{2,64}$")]
    category: Literal["identity", "hair", "proportion", "outfit", "signature_prop"]
    severity: Literal["critical", "major", "minor"]
    source_paths: list[Annotated[str, Field(min_length=1, max_length=200)]] = Field(min_length=1, max_length=8)
    applies_when: AppliesWhen = Field(default_factory=AppliesWhen)
    # Judged only where the image shows one of these regions.
    visible_when: list[RuleRegion] = Field(min_length=1, max_length=len(RULE_REGIONS))
    expected: Predicate
    forbidden: list[Predicate] = Field(default_factory=list, max_length=6)
    # Derived from the predicates when empty.
    prompt_keep: Text = ""
    prompt_avoid: Text = ""
    qc_method: Literal["vision", "ratio_measure", "none"] = "vision"
    # A rule reaches prompts and checks only when approved; an edit of a value it cites makes it
    # proposed again.
    status: Literal["proposed", "approved"]

    @model_validator(mode="after")
    def _method_fits(self) -> "Rule":
        measured = self.expected.type == "proportion"
        if measured != (self.qc_method == "ratio_measure") and self.qc_method != "none":
            raise ValueError(f"rule {self.rule_id}: a proportion is checked by ratio_measure, nothing else is")
        if self.qc_method == "vision" and isinstance(self.expected, AttributeEquals) and observed_key(self.expected.path) is None:
            raise ValueError(f"rule {self.rule_id}: '{self.expected.path}' cannot be checked by vision")
        return self


class CharacterDnaV2(_Strict):
    schema_version: Literal[2]
    versions: Versions = Field(default_factory=Versions)
    fingerprints: Fingerprints = Field(default_factory=Fingerprints)
    identity: Identity = Field(default_factory=Identity)
    physical: Physical = Field(default_factory=Physical)
    face: Face = Field(default_factory=Face)
    hair: Hair = Field(default_factory=Hair)
    personality: Personality = Field(default_factory=Personality)
    performance: Performance = Field(default_factory=Performance)
    voice: Text = ""
    outfits: list[Outfit] = Field(min_length=1, max_length=12)
    active_outfit_id: Ident
    signature_props: list[SignatureProp] = Field(default_factory=list, max_length=12)
    # Continuity rules (spec 9.1, step 1D).
    rules: list[Rule] = Field(default_factory=list, max_length=40)
    # Typed references (spec 6.2, step 1C); empty until the entry's legacy references are imported.
    references: list[Reference] = Field(default_factory=list, max_length=32)
    sources: dict[Annotated[str, Field(pattern=r"^[a-z0-9_]{1,64}$")], Source] = Field(default_factory=dict, max_length=40)
    provenance: dict[str, ProvenanceRecord] = Field(default_factory=dict)
    history: list[HistoryItem] = Field(default_factory=list, max_length=MAX_HISTORY)

    @model_validator(mode="after")
    def _consistent(self) -> "CharacterDnaV2":
        outfit_ids = [o.id for o in self.outfits]
        if len(outfit_ids) != len(set(outfit_ids)):
            raise ValueError("outfit ids must be unique")
        if self.active_outfit_id not in outfit_ids:
            raise ValueError(f"active_outfit_id '{self.active_outfit_id}' names no outfit")
        prop_ids = [p.id for p in self.signature_props]
        if len(prop_ids) != len(set(prop_ids)):
            raise ValueError("signature prop ids must be unique")
        for prop in self.signature_props:
            unknown = [o for o in prop.outfit_ids or [] if o not in outfit_ids]
            if unknown:
                raise ValueError(f"signature prop '{prop.id}' names unknown outfits: {', '.join(unknown)}")
        _check_references(self.references, outfit_ids, prop_ids)
        _check_rules(self.rules, outfit_ids, prop_ids, set(content_paths(self)))
        errors = provenance_errors(self)
        if errors:
            raise ValueError("; ".join(errors[:10]))
        return self


def _check_references(refs: list[Reference], outfit_ids: list[str], prop_ids: list[str]) -> None:
    """One item per asset; one approved canonical and face sheet, one per outfit and per prop."""
    assets = [r.asset_id for r in refs]
    if len(assets) != len(set(assets)):
        raise ValueError("a reference image is listed twice")
    slots: dict[tuple[str, str | None], str] = {}
    for ref in refs:
        if ref.outfit_id and ref.outfit_id not in outfit_ids:
            raise ValueError(f"reference {ref.asset_id} names unknown outfit '{ref.outfit_id}'")
        if ref.prop_id and ref.prop_id not in prop_ids:
            raise ValueError(f"reference {ref.asset_id} names unknown signature prop '{ref.prop_id}'")
        if ref.status != "approved" or ref.kind in ("legacy", "group"):
            continue
        slot = (ref.kind, ref.outfit_id or ref.prop_id)
        if slot in slots:
            raise ValueError(f"two approved {ref.kind} references ({slots[slot]}, {ref.asset_id})")
        slots[slot] = ref.asset_id


def _check_rules(rules: list[Rule], outfit_ids: list[str], prop_ids: list[str], paths: set[str]) -> None:
    ids = [r.rule_id for r in rules]
    if len(ids) != len(set(ids)):
        raise ValueError("rule ids must be unique")
    for rule in rules:
        for path in rule.source_paths:
            if path not in paths:
                raise ValueError(f"rule {rule.rule_id} cites unknown field '{path}'")
        unknown = [o for o in rule.applies_when.outfit_ids or [] if o not in outfit_ids]
        if unknown:
            raise ValueError(f"rule {rule.rule_id} names unknown outfits: {', '.join(unknown)}")
        for predicate in (rule.expected, *rule.forbidden):
            if isinstance(predicate, (PropAt, PropAbsent)) and predicate.prop_id not in prop_ids:
                raise ValueError(f"rule {rule.rule_id} names unknown signature prop '{predicate.prop_id}'")
            if isinstance(predicate, AttributeEquals) and predicate.path not in paths:
                raise ValueError(f"rule {rule.rule_id} compares unknown field '{predicate.path}'")


# --- field paths (spec 5.1) ---------------------------------------------------------------------

_LEAF_SECTIONS = {
    "identity": ("canonical_name", "aliases", "story_age", "visual_age", "gender", "role", "summary", "canonical_version"),
    "physical": ("height_cm", "head_to_body", "body_type", "shoulders", "limbs", "skin_tone", "posture"),
    "face": ("signature", "brows", "nose", "mouth", "jaw_chin", "ears", "marks"),
    "hair": ("color", "length", "style", "texture", "bangs", "signature_strands"),
    "personality": ("core_traits", "temperament"),
}
_OUTFIT_FIELDS = ("name", "signature", "upper", "outerwear", "lower", "footwear", "palette", "back_view", "details", "variations")


def _empty(value: Any) -> bool:
    if value is None or value is False:
        return True
    if isinstance(value, str):
        return not value.strip()
    if isinstance(value, (list, tuple)):
        return len(value) == 0
    if isinstance(value, Mapping):
        return all(_empty(v) for v in value.values())
    return False


def content_paths(profile: CharacterDnaV2) -> dict[str, Any]:
    """Every content field path of the profile with its current value (empty ones included)."""
    data = profile.model_dump(mode="json")
    paths: dict[str, Any] = {}
    for section, fields in _LEAF_SECTIONS.items():
        for name in fields:
            paths[f"{section}.{name}"] = data[section][name]
    for relation in data["physical"]["height_relations"]:
        paths[f"physical.height_relations.{relation['relative_to']}"] = {
            k: v for k, v in relation.items() if k != "relative_to"
        }
    paths["face.eyes.shape"] = data["face"]["eyes"]["shape"]
    paths["face.eyes.color"] = data["face"]["eyes"]["color"]
    for view, value in data["hair"]["views"].items():
        paths[f"hair.views.{view}"] = value
    perf = data["performance"]
    paths["performance.expression_baseline"] = perf["expression_baseline"]
    paths["performance.acting"] = perf["acting"]
    paths["performance.movement"] = perf["movement"]
    for expression_id, expression in perf["expressions"].items():
        paths[f"performance.expressions.{expression_id}"] = expression
    paths["voice"] = data["voice"]
    for outfit in data["outfits"]:
        for name in _OUTFIT_FIELDS:
            paths[f"outfits.{outfit['id']}.{name}"] = outfit[name]
    for prop in data["signature_props"]:
        paths[f"signature_props.{prop['id']}"] = {k: v for k, v in prop.items() if k not in ("id", "version", "prop_code")}
    return paths


def provenance_errors(profile: CharacterDnaV2) -> list[str]:
    """Coverage and invariants of spec 5.1 and 5.3; an empty list means valid."""
    errors: list[str] = []
    paths = content_paths(profile)
    for path, record in profile.provenance.items():
        if path not in paths:
            errors.append(f"provenance names an unknown field '{path}'")
            continue
        value_empty = _empty(paths[path])
        if record.status == "missing" and not value_empty:
            errors.append(f"'{path}' is missing but has a value")
        if record.status != "missing":
            if value_empty:
                errors.append(f"'{path}' is {record.status} but has no value")
            if not record.source_id:
                errors.append(f"'{path}' is {record.status} without a source_id")
        for source_id in [record.source_id, *(a.source_id for a in record.alternatives)]:
            if source_id and source_id not in profile.sources:
                errors.append(f"'{path}' cites unknown source '{source_id}'")
    for path, value in paths.items():
        if not _empty(value) and path not in profile.provenance:
            errors.append(f"'{path}' has a value but no provenance record")
    return errors


def approved_values(profile: CharacterDnaV2) -> dict[str, Any]:
    paths = content_paths(profile)
    return {p: paths[p] for p, r in profile.provenance.items() if r.status == "approved" and p in paths}


# --- fingerprints (spec 7) ----------------------------------------------------------------------

def _digest(values: Mapping[str, Any]) -> str | None:
    if not values:
        return None
    blob = json.dumps(dict(sorted(values.items())), sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(blob.encode("utf-8")).hexdigest()


def compute_fingerprints(profile: CharacterDnaV2) -> Fingerprints:
    """Visual and per-outfit fingerprints over approved values only: a proposal changes nothing."""
    approved = approved_values(profile)
    always_owned = {f"signature_props.{p.id}" for p in profile.signature_props if p.ownership == "always_owned"}
    visual = {
        p: v for p, v in approved.items()
        if p.startswith(("physical.", "face.", "hair.")) or p in always_owned
    }
    outfits: dict[str, str | None] = {}
    for outfit in profile.outfits:
        props = {f"signature_props.{p.id}" for p in profile.signature_props
                 if p.ownership == "outfit" and outfit.id in (p.outfit_ids or [])}
        values = {p: v for p, v in approved.items() if p.startswith(f"outfits.{outfit.id}.") or p in props}
        if values:
            values["version"] = outfit.version
        outfits[outfit.id] = _digest(values)
    return Fingerprints(visual=_digest(visual), outfits=outfits)


# --- derived traits and readiness ---------------------------------------------------------------

def derived_traits(profile: CharacterDnaV2) -> str:
    """The ``immutable_traits`` text built from approved values only (the wide-shot selection)."""
    a = approved_values(profile)

    def joined(*paths: str) -> str:
        parts = []
        for path in paths:
            value = a.get(path)
            if isinstance(value, list):
                value = ", ".join(str(v) for v in value if str(v).strip())
            if value not in (None, "") and str(value).strip():
                parts.append(str(value).strip())
        return ", ".join(parts)

    eyes = " ".join(p for p in (a.get("face.eyes.shape", ""), a.get("face.eyes.color", "")) if p)
    build = joined("physical.body_type")
    if "physical.head_to_body" in a:
        build = ", ".join(p for p in (build, f"about {a['physical.head_to_body']:g} heads tall") if p)
    if "physical.height_cm" in a:
        build = ", ".join(p for p in (build, f"{a['physical.height_cm']:g} cm") if p)
    anchors = [v.get("anchor", "") for p, v in a.items() if p.startswith("physical.height_relations.")]
    build = "; ".join(p for p in (build, *[x for x in anchors if x]) if p)
    props = [str(v.get("description", "")).strip() for p, v in a.items() if p.startswith("signature_props.")]
    segments = [
        ("face", joined("face.signature")),
        ("eyes", f"{eyes} eyes" if eyes else ""),
        ("hair", joined("hair.color", "hair.style", "hair.length", "hair.bangs", "hair.signature_strands")),
        ("build", build),
        ("apparent age", f"{a['identity.visual_age']} years old" if "identity.visual_age" in a else ""),
        ("signature expression", joined("performance.expression_baseline")),
        ("signature detail", ", ".join(p for p in props if p)),
    ]
    text = "; ".join(f"{label}: {value}" for label, value in segments if value)
    acting = joined("performance.acting")
    return text + (f"; acting: {acting}" if acting else "")


def eyes_phrase(a: Mapping[str, Any]) -> str:
    """Eye shape and colour from approved values, without saying "eyes" or the colour twice
    ("large round wide-open eyes" + "blue" -> "large round wide-open eyes, blue eyes")."""
    shape, color = str(a.get("face.eyes.shape") or "").strip(), str(a.get("face.eyes.color") or "").strip()
    if shape and "eye" in shape.casefold():
        return shape if not color or color.casefold() in shape.casefold() else f"{shape}, {color} eyes"
    eyes = " ".join(p for p in (shape, color) if p)
    return f"{eyes} eyes" if eyes else ""


def readiness(profile: CharacterDnaV2) -> list[str]:
    """Unmet items of the readiness gate (spec 13.1); empty means ready."""
    a = approved_values(profile)
    missing: list[str] = []
    for path, label in (
        ("identity.canonical_name", "canonical name"), ("identity.story_age", "story age"),
        ("identity.visual_age", "visual age"), ("identity.role", "role"),
        ("physical.head_to_body", "head-to-body ratio"), ("physical.body_type", "body type"),
        ("face.signature", "face signature"), ("face.eyes.shape", "eye shape"), ("face.eyes.color", "eye colour"),
        ("hair.color", "hair colour"), ("hair.style", "hair style"),
        ("hair.views.front", "hair front view"), ("hair.views.back", "hair back view"),
    ):
        if path not in a:
            missing.append(f"approved {label} ({path})")
    if not any(p.startswith("physical.height_relations.") for p in a):
        missing.append("an approved height relation")
    if not any(p.startswith(f"outfits.{profile.active_outfit_id}.") for p in a):
        missing.append(f"an approved active outfit ({profile.active_outfit_id})")
    if any(r.status == "conflict" for r in profile.provenance.values()):
        missing.append("no field in conflict")
    approved = [r for r in profile.references if r.status == "approved"]
    for kind, label in (("canonical", "canonical image"), ("face_sheet", "face sheet")):
        if not any(r.kind == kind for r in approved):
            missing.append(f"an approved {label}")
    if not any(r.kind == "turnaround" and r.outfit_id == profile.active_outfit_id for r in approved):
        missing.append(f"an approved turnaround of the active outfit ({profile.active_outfit_id})")
    if any(r.status == "needs_revalidation" for r in profile.references):
        missing.append("no reference needing revalidation")
    missing += rule_gaps(profile)
    return missing


def rule_gaps(profile: CharacterDnaV2) -> list[str]:
    """Critical paths and signature props without an approved rule (spec 9.1 coverage)."""
    approved = [r for r in profile.rules if r.status == "approved"]
    cited = {p for r in approved for p in r.source_paths}
    props = {pr.prop_id for r in approved for pr in (r.expected, *r.forbidden) if isinstance(pr, (PropAt, PropAbsent))}
    gaps = [f"an approved rule for {path}" for path in CRITICAL_RULE_PATHS if path not in cited]
    gaps += [f"an approved rule for the signature prop '{p.id}'" for p in profile.signature_props
             if p.id not in props and f"signature_props.{p.id}" not in cited]
    return gaps


# --- upgrade from version 1 (spec 14.2) ---------------------------------------------------------

V1_KEYS = ("face", "eyes", "hair", "build", "apparent_age", "expression", "signature_detail")
_V1_SOURCE_ID = "src_dna_v1"


def _acting_of(traits: str) -> str:
    marker = "; acting: "
    if traits.startswith("acting: "):
        return traits[len("acting: "):].strip()
    return traits.split(marker, 1)[1].strip() if marker in traits else ""


def upgrade_from_v1(
    *, display_name: str, attributes: Mapping[str, Any], immutable_traits: str, now: str
) -> CharacterDnaV2:
    """A version-2 profile with every carried value ``proposed`` from a single version-1 source.

    The version-1 text is not parsed into finer fields: each field moves whole to its section, so
    nothing is invented. ``signature_detail`` becomes ``identity.summary`` (typed rules arrive in step
    1D); the project's current outfit becomes outfit ``episode`` as one detail line for the operator to
    split.
    """
    v1 = attributes.get("dna") if isinstance(attributes.get("dna"), Mapping) else {}
    text = {k: " ".join(str(v1.get(k) or "").split()) for k in V1_KEYS}
    outfit_text = " ".join(str(attributes.get("current_outfit") or "").split())
    voice = " ".join(str(attributes.get("voice") or "").split())
    acting = _acting_of(immutable_traits)
    # Only an explicit "N-year-old" / "N years" is read as an age; "late 30s" stays text-only.
    age_match = re.search(r"\b(\d{1,3})[- ]years?\b", text["apparent_age"])
    data: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "identity": {"canonical_name": display_name, "summary": text["signature_detail"],
                     "visual_age": int(age_match.group(1)) if age_match else None},
        "physical": {"body_type": text["build"]},
        "face": {"signature": text["face"], "eyes": {"shape": text["eyes"]}},
        "hair": {"style": text["hair"]},
        "performance": {"expression_baseline": text["expression"], "acting": acting},
        "voice": voice,
        "outfits": [{"id": "episode", "name": "project outfit", "details": [outfit_text] if outfit_text else []}],
        "active_outfit_id": "episode",
        "sources": {_V1_SOURCE_ID: {
            "type": "ai", "captured_at": now,
            "note": "carried from DNA version 1; where each value came from was not recorded",
        }},
    }
    provenance = {}
    for path, value in _paths_of_dict(data).items():
        if not _empty(value):
            provenance[path] = {"status": "proposed", "source_id": _V1_SOURCE_ID, "proposed_at": now}
    data["provenance"] = provenance
    data["history"] = [{"path": "*", "before": None, "after": "upgraded from DNA version 1",
                        "status": "proposed", "source_id": _V1_SOURCE_ID, "at": now}]
    upgraded = CharacterDnaV2.model_validate(data)
    upgraded.fingerprints = compute_fingerprints(upgraded)
    return upgraded


def _paths_of_dict(data: Mapping[str, Any]) -> dict[str, Any]:
    """``content_paths`` of a raw document that has no provenance yet."""
    raw = copy.deepcopy(dict(data))
    raw["provenance"] = {}
    return content_paths(_ShapeOnly.model_validate(raw))


class _ShapeOnly(CharacterDnaV2):
    """The profile's shape without the provenance coverage check (used while building one)."""

    @model_validator(mode="after")
    def _consistent(self) -> "_ShapeOnly":  # type: ignore[override]
        return self


# --- edits and approvals (spec 5.2–5.3) ---------------------------------------------------------

class DnaEditError(ValueError):
    """An edit the profile cannot take; the message names the field."""


def _set_path(data: dict[str, Any], path: str, value: Any) -> Any:
    """Set a content path in the raw profile document; returns the previous value."""
    parts = path.split(".")
    if parts[0] == "outfits" and len(parts) == 3:
        outfit = next((o for o in data["outfits"] if o["id"] == parts[1]), None)
        if outfit is None:
            raise DnaEditError(f"unknown outfit '{parts[1]}'")
        before, outfit[parts[2]] = outfit.get(parts[2]), value
        return before
    if parts[0] == "signature_props" and len(parts) == 2:
        props = data["signature_props"]
        index = next((i for i, p in enumerate(props) if p["id"] == parts[1]), None)
        if not isinstance(value, Mapping):
            raise DnaEditError(f"'{path}' takes the whole prop design as an object")
        new = {"id": parts[1], **{k: v for k, v in value.items() if k != "id"}}
        if index is None:
            props.append(new)
            return None
        before = props[index]
        props[index] = {**new, "version": int(before.get("version", 1)) + 1}
        return before
    if parts[:2] == ["physical", "height_relations"] and len(parts) == 3:
        relations = data["physical"]["height_relations"]
        index = next((i for i, r in enumerate(relations) if r["relative_to"] == parts[2]), None)
        new = {"relative_to": parts[2], **(dict(value) if isinstance(value, Mapping) else {"anchor": value})}
        if index is None:
            relations.append(new)
            return None
        before, relations[index] = relations[index], new
        return before
    if parts[:2] == ["performance", "expressions"] and len(parts) == 3:
        before = data["performance"]["expressions"].get(parts[2])
        data["performance"]["expressions"][parts[2]] = value
        return before
    node = data
    for part in parts[:-1]:
        if not isinstance(node, dict) or part not in node:
            raise DnaEditError(f"unknown field '{path}'")
        node = node[part]
    if not isinstance(node, dict) or parts[-1] not in node:
        raise DnaEditError(f"unknown field '{path}'")
    before, node[parts[-1]] = node[parts[-1]], value
    return before


def _finish(data: dict[str, Any], before: CharacterDnaV2, now: str, changed: Iterable[str]) -> CharacterDnaV2:
    """Validate the edited document, refresh fingerprints and versions, append history."""
    data["history"] = data.get("history", [])[-MAX_HISTORY:]
    try:
        profile = CharacterDnaV2.model_validate(data)
    except ValidationError as exc:
        raise DnaEditError(str(exc.errors()[0].get("msg", exc))) from exc
    old = before.fingerprints if before.fingerprints.visual or before.fingerprints.outfits else compute_fingerprints(before)
    new = compute_fingerprints(profile)
    approved_changed = any(
        profile.provenance.get(p) and profile.provenance[p].status == "approved" for p in changed
    ) or approved_values(profile) != approved_values(before)
    if approved_changed:
        profile.versions.profile = before.versions.profile + 1
    if new.visual != old.visual and new.visual is not None:
        profile.versions.visual = before.versions.visual + 1
    profile.fingerprints = new
    # A rule judges against the approved values it cites: when one of them changes, the operator
    # approves the rule again (its vocabulary may no longer fit).
    before_values, after_values = approved_values(before), approved_values(profile)
    for rule in profile.rules:
        if rule.status == "approved" and any(before_values.get(p) != after_values.get(p) for p in rule.source_paths):
            rule.status = "proposed"
    return profile


def apply_changes(
    profile: CharacterDnaV2,
    changes: list[Mapping[str, Any]],
    *,
    source: Mapping[str, Any] | None,
    now: str,
) -> CharacterDnaV2:
    """Set field values.

    ``source`` None means the operator typed the values in the Studio: they are ``approved`` with an
    ``operator``/``studio`` source. With a source (an operator prompt, a wiki page, a script), the values
    are ``proposed``; a source of lower precedence than the field's current one does not overwrite it
    and is kept in ``alternatives`` (spec 5.2).
    """
    if not changes:
        raise DnaEditError("no changes")
    data = profile.model_dump(mode="json")
    if source is None:
        source = {"type": "operator", "channel": "studio", "captured_at": now}
        status: FieldStatus = "approved"
    else:
        status = "proposed"
    try:
        Source.model_validate(source)
    except ValidationError as exc:
        raise DnaEditError(f"source: {exc.errors()[0].get('msg')}") from exc
    source_id = f"src_{hashlib.sha256(json.dumps(dict(source), sort_keys=True).encode()).hexdigest()[:12]}"
    data["sources"].setdefault(source_id, dict(source))
    new_rank = SOURCE_PRECEDENCE[source["type"]]
    touched: list[str] = []
    for change in changes:
        path, value = str(change.get("path") or ""), change.get("value")
        record = data["provenance"].get(path)
        current_rank = (
            SOURCE_PRECEDENCE[data["sources"][record["source_id"]]["type"]]
            if record and record.get("source_id") and record["status"] != "missing" else 99
        )
        if record and record["status"] != "missing" and new_rank > current_rank:
            # A weaker source: kept as an alternative, the value does not change.
            record.setdefault("alternatives", []).append({"value": value, "source_id": source_id})
            touched.append(path)
            continue
        before_value = _set_path(data, path, value)
        alternatives = list((record or {}).get("alternatives", []))
        if record and record["status"] != "missing" and not _empty(before_value) and record.get("source_id"):
            alternatives.append({"value": before_value, "source_id": record["source_id"]})
        if _empty(value):
            data["provenance"][path] = {"status": "missing", "note": "cleared", "alternatives": alternatives}
        else:
            data["provenance"][path] = {
                "status": status, "source_id": source_id, "quote": str(change.get("quote") or "")[:1000],
                "alternatives": alternatives[-10:], "proposed_at": now,
                "approved_at": now if status == "approved" else None,
            }
        data["history"].append({"path": path, "before": before_value, "after": value,
                                "status": data["provenance"][path]["status"],
                                "source_id": source_id, "at": now})
        touched.append(path)
    return _finish(data, profile, now, touched)


def approve(profile: CharacterDnaV2, paths: list[str], *, now: str) -> CharacterDnaV2:
    """The operator confirms proposed values; a conflict is resolved by an edit, not an approval."""
    if not paths:
        raise DnaEditError("no fields to approve")
    data = profile.model_dump(mode="json")
    for path in paths:
        record = data["provenance"].get(path)
        if record is None:
            raise DnaEditError(f"'{path}' has no value to approve")
        if record["status"] == "approved":
            continue
        if record["status"] != "proposed":
            raise DnaEditError(f"'{path}' is {record['status']}; edit it instead")
        record["status"], record["approved_at"] = "approved", now
        data["history"].append({"path": path, "before": None, "after": None, "status": "approved",
                                "source_id": record.get("source_id"), "at": now})
    return _finish(data, profile, now, paths)


def is_v2(attributes: Mapping[str, Any] | None) -> bool:
    dna = (attributes or {}).get("dna")
    return isinstance(dna, Mapping) and dna.get("schema_version") == SCHEMA_VERSION
