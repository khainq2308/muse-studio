"""Prompts and reference picks for generated Story Bible references and shot first frames (ADR-020).

Pure functions over Story Bible entries and shots, so the rules are testable without a provider.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from muse_orchestrator.services.prompt_compiler import INTERIOR_WEATHER_RULE, location_is_interior

# muse2api accepts at most four reference images per image request.
MAX_REFERENCE_IMAGES = 4
REFERENCE_ENTRY_TYPES = frozenset({"character", "location", "prop"})

_SHOT_SIZE_WORDS = {
    "extreme_wide": "extreme wide shot",
    "wide": "wide shot",
    "medium_wide": "medium-wide shot",
    "medium": "medium shot",
    "medium_close_up": "medium close-up",
    "close_up": "close-up",
    "extreme_close_up": "extreme close-up",
    "over_the_shoulder": "over-the-shoulder shot",
    "two_shot": "two-shot",
}


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split()).strip(" .;")


def _style_line(style: Any | None) -> str:
    if style is None:
        return ""
    attrs = style.mutable_attributes or {}
    parts = [_clean(style.display_name), _clean(style.immutable_traits)]
    if attrs.get("color_palette"):
        parts.append("palette: " + _clean(attrs["color_palette"]))
    return "; ".join(p for p in parts if p)


def _negative_line(style: Any | None) -> str:
    if style is None:
        return ""
    terms = (style.mutable_attributes or {}).get("negative_constraints") or []
    return ", ".join(_clean(t) for t in terms if _clean(t))


def bible_reference_prompt(entry: Any, style: Any | None) -> str:
    """One reference still for a character, location or prop of the Story Bible."""
    attrs = entry.mutable_attributes or {}
    name, traits = _clean(entry.display_name), _clean(entry.immutable_traits)
    if entry.entry_type == "character":
        lines = [
            f"Character reference sheet of {name}: a single full-body front view, standing in a neutral pose, "
            "arms relaxed, the whole figure visible from head to shoes, plain light-gray studio background, "
            "even soft lighting, no other characters.",
            f"Appearance: {traits}.",
        ]
        if attrs.get("current_outfit"):
            lines.append(f"Outfit: {_clean(attrs['current_outfit'])}.")
    elif entry.entry_type == "location":
        lines = [
            f"Location reference of {name}: a wide establishing view that shows the full layout, "
            "no people, no characters.",
            f"Layout: {traits}.",
        ]
        if attrs.get("lighting_rule"):
            lines.append(f"Lighting: {_clean(attrs['lighting_rule'])}.")
    else:
        lines = [
            f"Prop reference of {name}: the object alone, centered, clearly visible, plain neutral background, "
            "no hands, no people.",
            f"Details: {traits}.",
        ]
    style_line = _style_line(style)
    if style_line:
        lines.append(f"Style: {style_line}.")
    negative = _negative_line(style)
    if negative:
        lines.append(f"Avoid: {negative}, text, captions, watermark.")
    else:
        lines.append("No text, captions or watermark.")
    return "\n".join(lines)


def _entry_for(code: str, entries: Mapping[str, Any]) -> Any | None:
    return entries.get(code)


def shot_first_frame_prompt(shot: Any, entries: Mapping[str, Any], style: Any | None) -> str:
    """The still that opens ``shot``: its explicit first-frame prompt, or one built from its fields.

    The built prompt names every cast member with their locked look and the shot's outfit, so
    the image model sees the same descriptions as the reference images it receives.
    """
    explicit = _clean(getattr(shot, "first_frame_prompt", ""))
    lines: list[str] = []
    framing = ", ".join(
        p for p in (
            _SHOT_SIZE_WORDS.get(shot.shot_size or "", _clean(shot.shot_size).replace("_", " ")),
            _clean(shot.camera_angle).replace("_", " "),
        ) if p
    )
    if explicit:
        lines.append(f"Opening frame of a film shot: {explicit}.")
    else:
        start = _clean(shot.action_start) or _clean(shot.action)
        lines.append(f"Opening frame of a film shot, a single still image: {start}.")
    if framing:
        lines.append(f"Framing: {framing}.")
    if _clean(shot.composition):
        lines.append(f"Composition: {_clean(shot.composition)}.")
    outfits = shot.outfit_overrides or {}
    for code in shot.subject_codes or []:
        entry = _entry_for(code, entries)
        if entry is None:
            continue
        outfit = _clean(outfits.get(code)) or _clean((entry.mutable_attributes or {}).get("current_outfit"))
        look = _clean(entry.immutable_traits)
        line = f"{_clean(entry.display_name)}: {look}"
        if outfit:
            line += f"; wearing {outfit}"
        lines.append(line + ".")
    location = _entry_for(shot.location_code or "", entries)
    if location is not None:
        lines.append(f"Setting, {_clean(location.display_name)}: {_clean(location.immutable_traits)}.")
        lighting = _clean((location.mutable_attributes or {}).get("lighting_rule"))
        if lighting:
            lines.append(f"Lighting: {lighting}.")
        if location_is_interior(
            location.display_name, location.immutable_traits,
            (location.mutable_attributes or {}).get("space"),
        ):
            lines.append(INTERIOR_WEATHER_RULE)
    for code in shot.prop_codes or []:
        prop = _entry_for(code, entries)
        if prop is not None:
            lines.append(f"Prop, {_clean(prop.display_name)}: {_clean(prop.immutable_traits)}.")
    style_line = _style_line(style)
    if style_line:
        lines.append(f"Style: {style_line}.")
    lines.append(
        "Keep every character's face, hair and outfit exactly as in the attached reference images. "
        "No text, captions or watermark."
    )
    return "\n".join(lines)


def shot_reference_asset_ids(shot: Any, entries: Mapping[str, Any]) -> list[str]:
    """Reference images for a shot's first frame, most important first, at most four.

    The shot's own references come first, then the first reference of each cast member in
    order, then the location, then props. Duplicates are skipped.
    """
    picked: list[str] = []

    def add(asset_ids: Sequence[str] | None) -> None:
        for asset_id in asset_ids or []:
            if asset_id and asset_id not in picked and len(picked) < MAX_REFERENCE_IMAGES:
                picked.append(asset_id)

    add(shot.reference_asset_ids)
    for code in [*(shot.subject_codes or []), shot.location_code or "", *(shot.prop_codes or [])]:
        entry = _entry_for(code, entries)
        if entry is not None and entry.reference_asset_ids:
            add(entry.reference_asset_ids[:1])
    return picked
