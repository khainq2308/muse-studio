"""Character content of the three prompts from an approved DNA version-2 profile (spec 8.4–8.5).

- **First-frame image:** name, view sentence, DNA parts of the opening regions, active outfit, props
  with state and side, expression of the state; never personality.
- **Full shot** (text-to-video): the same for the planned clip regions, plus movement and acting.
- **Image-to-video:** per character an identity lock, an appearance lock and a state lock, only when
  the ``video_identity_locks`` setting is on (D7: the locks are off until an extended A/B run).

Only approved values are read (spec 5.3), and only for a character that passes readiness (13.1);
``profile_for_prompts`` is that gate: readiness needs the reference sheets of step 1C and the rules
of step 1D; until a character passes it, its prompts keep their version-1 text. Lengths come from the
``prompt_budgets`` setting: parts are added by priority while they fit, never cut mid-part.
``Keep:``/``Avoid:`` lines come from the character's approved rules (step 1D,
``services/character_rules.py``). Priority: view, Keep, the core parts (face, hair colour and style,
outfit, props), then Avoid, then the details (face details, hair view, build). An Avoid line placed
before the outfit once used the whole budget, so prompts said "Avoid: royal blue blazer" and never
"navy blazer" (Conan, DNA v2 regeneration, 2026-10-31).
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from muse_orchestrator.services.character_dna import (
    CharacterDnaV2, approved_values, derived_traits, eyes_phrase, is_v2, readiness,
)
from muse_orchestrator.services.shot_state import EffectiveCharacter, view_sentence


@dataclass(frozen=True)
class PromptBudget:
    character_words: int
    total_words: int


@dataclass
class CharacterBlock:
    text: str
    omitted: list[str] = field(default_factory=list)


def budget_for(budgets: Mapping[str, Any], model: str | None = None) -> PromptBudget:
    """The budget of a model, else ``default``. Prompts are compiled before a model is chosen, so
    the compiler uses ``default``; a per-model entry applies where the model is known."""
    raw = budgets.get(model or "") or budgets.get("default")
    if raw is None:
        return PromptBudget(character_words=90, total_words=360)
    get = raw.get if isinstance(raw, Mapping) else lambda k: getattr(raw, k)
    return PromptBudget(character_words=int(get("character_words")), total_words=int(get("total_words")))


def per_character(budget: PromptBudget, characters: int) -> int:
    """Words for one character's block: its own cap, and a fair share of the total."""
    return max(1, min(budget.character_words, budget.total_words // max(1, characters)))


def profile_for_prompts(attributes: Mapping[str, Any] | None) -> CharacterDnaV2 | None:
    """The version-2 profile when it may drive prompts (approved and ready), else None."""
    if not is_v2(attributes):
        return None
    try:
        profile = CharacterDnaV2.model_validate((attributes or {}).get("dna"))
    except ValueError:
        return None
    return profile if not readiness(profile) else None


def dna_look(attributes: Mapping[str, Any] | None) -> tuple[str, str] | None:
    """``(look, active outfit)`` of a ready version-2 profile, for text that describes the character
    outside the prompt blocks (the frame check's "locked look"); None until the character is ready,
    when callers keep the entry's version-1 text."""
    profile = profile_for_prompts(attributes)
    if profile is None:
        return None
    _upper, full = _outfit(profile, approved_values(profile), None, back=False)
    return derived_traits(profile), full.removeprefix("wearing ")


def _words(text: str) -> int:
    return len(text.split())


def _fit(parts: Sequence[tuple[str, str]], limit: int) -> CharacterBlock:
    """Parts ``(label, text)`` in priority order, kept whole while they fit in ``limit`` words."""
    kept: list[str] = []
    omitted: list[str] = []
    used = 0
    for label, text in parts:
        if not text:
            continue
        if used + _words(text) > limit and kept:
            omitted.append(label)
            continue
        kept.append(text)
        used += _words(text)
    return CharacterBlock("; ".join(kept), omitted)


CORE_PARTS = frozenset({"face", "face_eyes", "face_mouth", "hair", "outfit"})


def _prioritised(
    view: str, keep: str, avoid: str, regions: Sequence[tuple[str, str]], tail: Sequence[tuple[str, str]],
) -> list[tuple[str, str]]:
    """View, Keep, core region parts, Avoid, other region parts, then ``tail``."""
    core = [p for p in regions if p[0] in CORE_PARTS or p[0].startswith("prop_")]
    rest = [p for p in regions if p not in core]
    return [("view", view), ("keep", keep), *core, ("avoid", avoid), *rest, *tail]


def _join(*values: Any) -> str:
    out = []
    for value in values:
        if isinstance(value, list):
            value = ", ".join(str(v) for v in value if str(v).strip())
        if value not in (None, "") and str(value).strip():
            out.append(str(value).strip())
    return ", ".join(out)


def _outfit(profile: CharacterDnaV2, a: Mapping[str, Any], outfit_id: str | None, *, back: bool) -> tuple[str, str]:
    """(upper body part, full outfit) of the outfit from approved values."""
    oid = outfit_id or profile.active_outfit_id
    get = lambda name: a.get(f"outfits.{oid}.{name}")  # noqa: E731
    upper = _join(get("upper"), get("outerwear"))
    full = _join(get("upper"), get("outerwear"), get("lower"), get("footwear"))
    if back and get("back_view"):
        full = _join(full, f"from behind: {get('back_view')}")
    return (f"wearing {upper}" if upper else "", f"wearing {full}" if full else "")


def _expression(a: Mapping[str, Any], expression: str | None) -> str:
    value = a.get(f"performance.expressions.{expression}") if expression else None
    if isinstance(value, Mapping):
        text = _join(*(f"{k} {v}" for k, v in value.items() if v and k != "intensity"))
        return f"expression: {text}" if text else ""
    baseline = a.get("performance.expression_baseline")
    return f"expression: {baseline}" if baseline else ""


def _region_parts(
    profile: CharacterDnaV2, a: Mapping[str, Any], character: EffectiveCharacter, regions: Sequence[str],
    cast: Sequence[str], props: Sequence[str],
) -> list[tuple[str, str]]:
    """DNA parts for planned regions (spec 8.4 table), most important first.

    The face view only decides whether face fields enter; the view itself is said once, by the
    view sentence. Naming the face-sheet panel that matches it comes with the sheets (step 1C).
    """
    r = set(regions)
    face_shown = bool(r & {"face", "face_eyes", "face_mouth"}) and character.face_view.view != "none"
    parts: list[tuple[str, str]] = []
    if face_shown and "face" in r:
        parts.append(("face", _join(a.get("face.signature"), eyes_phrase(a))))
        parts.append(("face_details", _join(a.get("face.brows"), a.get("face.nose"), a.get("face.mouth"),
                                            a.get("face.jaw_chin"), a.get("face.ears"), a.get("face.marks"))))
    else:
        if face_shown and "face_eyes" in r:
            parts.append(("face_eyes", eyes_phrase(a)))
        if face_shown and "face_mouth" in r:
            parts.append(("face_mouth", _join(a.get("face.mouth"))))
    hair_view = next((v for region, v in (("hair_front", "front"), ("hair_side", "profile"), ("hair_back", "back"))
                      if region in r), None)
    if hair_view or "full_body" in r:
        # Colour and style first, the (long) view description apart: a budget that cannot take the
        # view must still say the colour (Conan, 2026-10-31: "Avoid: brown hair" without "black").
        hair = _join(a.get("hair.color"), a.get("hair.style"))
        parts.append(("hair", f"hair: {hair}" if hair else ""))
        view = a.get(f"hair.views.{hair_view}") if hair_view else None
        parts.append(("hair_view", f"hair from the {hair_view}: {view}" if view else ""))
    upper, full = _outfit(profile, a, character.outfit_id, back=character.camera_view.angle == "back")
    if "full_body" in r:
        others = [c for c in cast if c != character.code]
        relations = [
            v.get("anchor", "") for p, v in a.items()
            if p.startswith("physical.height_relations.") and p.rsplit(".", 1)[1] in others and isinstance(v, Mapping)
        ]
        build = _join(a.get("physical.body_type"),
                      f"about {a['physical.head_to_body']:g} heads tall" if "physical.head_to_body" in a else None,
                      f"{a['physical.height_cm']:g} cm" if "physical.height_cm" in a else None,
                      a.get("physical.posture"))
        parts.append(("build", build))
        parts.append(("height_relations", "; ".join(x for x in relations if x)))
        parts.append(("outfit", full))
    elif "upper_body" in r or "lower_body" in r:
        parts.append(("shoulders", _join(a.get("physical.shoulders"))))
        parts.append(("outfit", full if "lower_body" in r else upper))
    for index, text in enumerate(props):
        parts.append((f"prop_{index}", text))
    return parts


def first_frame_block(
    name: str, profile: CharacterDnaV2, character: EffectiveCharacter, *, cast: Sequence[str],
    props: Sequence[str], words: int, keep: str = "", avoid: str = "",
) -> CharacterBlock:
    a = approved_values(profile)
    view = view_sentence(character.camera_view, character.head_turn)
    parts = _prioritised(view, keep, avoid, _region_parts(profile, a, character, character.opening_regions, cast, props),
                         [("expression", _expression(a, character.expression))])
    block = _fit(parts, words)
    return CharacterBlock(f"{name}: {block.text}" if block.text else name, block.omitted)


def full_shot_block(
    name: str, profile: CharacterDnaV2, character: EffectiveCharacter, *, cast: Sequence[str],
    props: Sequence[str], words: int, keep: str = "", avoid: str = "",
) -> CharacterBlock:
    a = approved_values(profile)
    movement = a.get("performance.movement")
    moves = _join(*(movement.get(k) for k in ("posture", "walk")), movement.get("gestures")) if isinstance(movement, Mapping) else ""
    parts = _prioritised(
        view_sentence(character.camera_view, character.head_turn), keep, avoid,
        _region_parts(profile, a, character, character.clip_regions, cast, props),
        [("expression", _expression(a, character.expression)),
         ("movement", f"moves: {moves}" if moves else ""),
         ("acting", f"acting: {a['performance.acting']}" if a.get("performance.acting") else "")],
    )
    block = _fit(parts, words)
    return CharacterBlock(f"{name} ({block.text})" if block.text else name, block.omitted)


def video_locks(
    name: str, profile: CharacterDnaV2, character: EffectiveCharacter, *, held_props: Sequence[str],
    signature_props: Sequence[str], facts: str, words: int,
) -> CharacterBlock:
    """Identity, appearance and state locks of one visible character for image-to-video."""
    a = approved_values(profile)
    identity = _join(a.get("face.signature"),
                     f"{a['hair.color']} hair" if a.get("hair.color") else None, a.get("hair.style"),
                     f"{a['face.eyes.color']} eyes" if a.get("face.eyes.color") else None,
                     f"about {a['physical.head_to_body']:g} heads tall" if "physical.head_to_body" in a else None)
    _upper, full = _outfit(profile, a, character.outfit_id, back=False)
    appearance = _join(full, *signature_props)
    state = _join(*held_props, facts)
    parts = [("identity", f"identity: {identity}" if identity else ""),
             ("appearance", f"appearance: {appearance}" if appearance else ""),
             ("state", f"state: {state}" if state else "")]
    block = _fit(parts, words)
    return CharacterBlock(f"{name} — {block.text}" if block.text else "", block.omitted)

