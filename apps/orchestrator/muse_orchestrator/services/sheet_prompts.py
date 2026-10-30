"""Prompts of a character's reference sheets (docs/CHARACTER_DNA_SPEC.md 6.2, 6.5; step 1C).

- **Canonical candidate:** the character's design, full body from the front with the face clear,
  plain background: the root of truth the operator picks among candidates (6.5).
- **Face sheet:** head views named by the anatomical side of the face they show (D46), each also said
  in screen terms (the image model mirrored sides until the screen terms were added: 2026-10-30
  view-following experiment), plus expressions with the same identity.
- **Turnaround:** one outfit, full body front, three-quarter, profile and back on a height scale.
- **Prop sheet:** a signature prop alone, front and side.

Only approved values are written (spec 5.3); a sheet is drawn to match the approved canonical image,
which the request attaches. Pure.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from muse_orchestrator.services.character_dna import CharacterDnaV2, approved_values

FACE_PANELS: dict[str, str] = {
    "front": "front view: the face looks straight at the viewer",
    "left_three_quarter": ("three-quarter view of the character's LEFT side: the face points toward the left side of "
                           "the image, the character's left cheek toward the viewer"),
    "left_profile": ("profile of the character's LEFT side: the face points to the left edge of the image, only "
                     "the left cheek and left ear are seen"),
    "right_three_quarter": ("three-quarter view of the character's RIGHT side: the face points toward the right side "
                            "of the image, the character's right cheek toward the viewer"),
    "right_profile": ("profile of the character's RIGHT side: the face points to the right edge of the image, "
                      "only the right cheek and right ear are seen"),
}
DEFAULT_PANELS = ("front", "left_three_quarter", "left_profile", "right_three_quarter", "right_profile")
SHEET_RULES = (
    "Plain light-gray background, even soft studio lighting, no shadows on the background, no scenery, no text, "
    "no labels, no captions, no watermark. Every view shows the same character with the same face, hair, "
    "proportions and colours."
)


def _join(*values: Any) -> str:
    """Non-empty values joined, each said once (style and texture are often the same word)."""
    out: list[str] = []
    for value in values:
        if isinstance(value, list):
            value = ", ".join(str(v) for v in value if str(v).strip())
        text = str(value).strip() if value not in (None, "") else ""
        if text and text.casefold() not in {o.casefold() for o in out}:
            out.append(text)
    return ", ".join(out)


def _eyes(a: Mapping[str, Any]) -> str:
    """Eye shape and colour, without repeating a colour or "eyes" the shape already says."""
    shape, color = str(a.get("face.eyes.shape") or "").strip(), str(a.get("face.eyes.color") or "").strip()
    if shape and "eye" in shape.casefold():
        return shape if not color or color.casefold() in shape.casefold() else f"{shape}, {color} eyes"
    eyes = " ".join(p for p in (shape, color) if p)
    return f"{eyes} eyes" if eyes else ""


def _name(profile: CharacterDnaV2, a: Mapping[str, Any], fallback: str) -> str:
    return str(a.get("identity.canonical_name") or fallback)


def _look(a: Mapping[str, Any]) -> list[str]:
    lines = []
    face = _join(a.get("face.signature"), _eyes(a), a.get("face.brows"), a.get("face.nose"),
                 a.get("face.mouth"), a.get("face.jaw_chin"), a.get("face.marks"))
    if face:
        lines.append(f"Face: {face}.")
    hair = _join(a.get("hair.color"), a.get("hair.length"), a.get("hair.style"), a.get("hair.texture"),
                 a.get("hair.bangs"), a.get("hair.signature_strands"))
    if hair:
        lines.append(f"Hair: {hair}.")
    for view in ("front", "three_quarter", "profile", "back"):
        if a.get(f"hair.views.{view}"):
            lines.append(f"Hair from the {view.replace('_', '-')}: {a[f'hair.views.{view}']}.")
    if a.get("physical.skin_tone"):
        lines.append(f"Skin: {a['physical.skin_tone']}.")
    return lines


def _exact_colours(profile: CharacterDnaV2, a: Mapping[str, Any], outfit_id: str | None) -> list[str]:
    """The approved colours said once more, strictly: generated sheets drifted to dark brown hair and a
    lighter blazer (Conan face sheet, 2026-10-31). "black" is spelled out as pure black."""
    parts = []
    hair = str(a.get("hair.color") or "").strip()
    if hair:
        parts.append(f"hair {hair}" + (" (pure jet black, not dark brown)" if hair.casefold() == "black" else ""))
    if a.get("face.eyes.color"):
        parts.append(f"eyes {a['face.eyes.color']}")
    oid = outfit_id or profile.active_outfit_id
    for name in ("outerwear", "lower"):
        if a.get(f"outfits.{oid}.{name}"):
            parts.append(str(a[f"outfits.{oid}.{name}"]))
    return [f"Exact colours, never lighter, browner or another hue: {'; '.join(parts)}."] if parts else []


def _build(a: Mapping[str, Any]) -> str:
    return _join(
        a.get("physical.body_type"),
        f"exactly {a['physical.head_to_body']:g} heads tall" if "physical.head_to_body" in a else None,
        f"{a['physical.height_cm']:g} cm" if "physical.height_cm" in a else None,
        a.get("physical.shoulders"), a.get("physical.limbs"), a.get("physical.posture"),
        f"apparent age {a['identity.visual_age']}" if "identity.visual_age" in a else None,
    )


def _outfit(profile: CharacterDnaV2, a: Mapping[str, Any], outfit_id: str) -> list[str]:
    get = lambda name: a.get(f"outfits.{outfit_id}.{name}")  # noqa: E731
    lines = []
    worn = _join(get("upper"), get("outerwear"), get("lower"), get("footwear"))
    if worn:
        lines.append(f"Outfit: {worn}.")
    if get("details"):
        lines.append(f"Outfit details: {_join(get('details'))}.")
    if get("back_view"):
        lines.append(f"Outfit from behind: {get('back_view')}.")
    return lines


def _signature_props(profile: CharacterDnaV2, a: Mapping[str, Any], outfit_id: str | None) -> list[str]:
    lines = []
    for prop in profile.signature_props:
        if f"signature_props.{prop.id}" not in a or not prop.description:
            continue
        if prop.ownership == "outfit" and outfit_id not in (prop.outfit_ids or []):
            continue
        anchor = prop.default_anchor
        where = (f"on the {anchor.side} {anchor.body_part} (the character's own {anchor.side})"
                 if anchor.side in ("left", "right") else f"on the {anchor.body_part}" if anchor.body_part != "none" else "")
        lines.append(f"{prop.description} {where}".strip())
    return [f"Always with: {'; '.join(lines)}."] if lines else []


def canonical_candidate_prompt(profile: CharacterDnaV2, display_name: str) -> str:
    a = approved_values(profile)
    name = _name(profile, a, display_name)
    lines = [
        f"Character design of {name}: one full-body view from the front, standing straight in a neutral pose, "
        "arms relaxed at the sides, the whole figure visible from head to shoes, the face clearly visible and "
        "unobstructed. The character alone.",
        *_look(a),
    ]
    build = _build(a)
    if build:
        lines.append(f"Body: {build}.")
    lines += _outfit(profile, a, profile.active_outfit_id)
    lines += _signature_props(profile, a, profile.active_outfit_id)
    lines += _exact_colours(profile, a, profile.active_outfit_id)
    lines.append(SHEET_RULES)
    return "\n".join(lines)


def face_sheet_prompt(profile: CharacterDnaV2, display_name: str, panels: Sequence[str] = DEFAULT_PANELS) -> str:
    a = approved_values(profile)
    name = _name(profile, a, display_name)
    views = [p for p in panels if p in FACE_PANELS]
    lines = [
        f"Face reference sheet of {name}, matching the attached canonical design exactly. Top row, left to right, "
        f"{len(views)} head-and-shoulders views at the same size and height:",
        *[f"{i}. {FACE_PANELS[p]}." for i, p in enumerate(views, 1)],
    ]
    if views == ["left_three_quarter", "front", "right_three_quarter"] or views == ["left_profile", "front", "right_profile"]:
        # A symmetric row: each side view turns outward, toward its own edge (the mirrored panel of
        # 2026-10-31 sat between two views facing the other way).
        lines.append("The row is symmetric: the left view faces the left edge of the image, the middle view faces "
                     "the viewer, the right view faces the right edge. No view is a mirror copy of another.")
    expressions = [k for k, v in a.items() if k.startswith("performance.expressions.")][:4]
    if expressions:
        lines.append("Bottom row, front view, the same face with these expressions: "
                     + "; ".join(f"{k.rsplit('.', 1)[1]} ({_join(*(f'{x} {y}' for x, y in a[k].items() if y and x != 'intensity'))})"
                                 for k in expressions) + ".")
    else:
        lines.append("Bottom row, front view, the same face: neutral, smiling, surprised, serious.")
    lines += _look(a)
    face_props = [p for p in profile.signature_props if p.default_anchor.body_part in ("face", "head")
                  and f"signature_props.{p.id}" in a and p.description]
    if face_props:
        lines.append(f"In every view: {'; '.join(p.description for p in face_props)}.")
    lines += _exact_colours(profile, a, None)
    lines.append(SHEET_RULES)
    return "\n".join(lines)


def turnaround_prompt(profile: CharacterDnaV2, display_name: str, outfit_id: str) -> str:
    a = approved_values(profile)
    name = _name(profile, a, display_name)
    lines = [
        f"Turnaround sheet of {name}, matching the attached canonical design exactly: four full-body views side by "
        "side at the same scale on one ground line, with thin horizontal guide lines marking each head height: "
        "1. front; 2. three-quarter view, the character's left side toward the viewer (the body turned toward the "
        "left side of the image); 3. profile of the character's left side (facing the left edge of the image); "
        "4. back view. Neutral standing pose, arms slightly away from the body.",
        *_look(a),
    ]
    build = _build(a)
    if build:
        lines.append(f"Body: {build}.")
    lines += _outfit(profile, a, outfit_id)
    lines += _signature_props(profile, a, outfit_id)
    lines += _exact_colours(profile, a, outfit_id)
    lines.append(SHEET_RULES)
    return "\n".join(lines)


def prop_sheet_prompt(profile: CharacterDnaV2, display_name: str, prop_id: str) -> str:
    a = approved_values(profile)
    prop = next(p for p in profile.signature_props if p.id == prop_id)
    return "\n".join([
        f"Prop reference sheet of {_name(profile, a, display_name)}'s {prop.description}: the object alone, two views "
        "side by side at the same scale: from the front and from the side. No hands, no people.",
        SHEET_RULES,
    ])


def missing_for_sheets(profile: CharacterDnaV2, kind: str) -> list[str]:
    """What must be approved before a sheet of ``kind`` may be drawn (spec 6.5)."""
    a = approved_values(profile)
    missing = []
    if kind != "canonical" and not any(r.kind == "canonical" and r.status == "approved" for r in profile.references):
        missing.append("an approved canonical image")
    for path, label in (("face.signature", "face signature"), ("hair.color", "hair colour"), ("hair.style", "hair style")):
        if kind != "prop_sheet" and path not in a:
            missing.append(f"approved {label} ({path})")
    return missing
