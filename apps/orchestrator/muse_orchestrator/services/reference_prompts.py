"""Prompts and reference picks for generated Story Bible references and shot first frames (ADR-020).

Pure functions over Story Bible entries and shots, so the rules are testable without a provider.
"""
from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any

from muse_orchestrator.services.prompt_compiler import (
    INTERIOR_WEATHER_RULE,
    QUOTED_WRITING,
    location_is_interior,
    screen_direction_sentence,
)
from muse_orchestrator.services.screen_direction import for_cast, is_partial_view
from muse_orchestrator.services.shot_logic import (
    SHELTER_WEATHER_RULE,
    entering_characters,
    hidden_props,
    present_in,
    out_of_frame,
    props_coming_in,
    sheltered_and_wet,
    unnamed_in_insert,
)

# muse2api accepts at most four reference images per image request.
MAX_REFERENCE_IMAGES = 4
REFERENCE_ENTRY_TYPES = frozenset({"character", "location", "prop"})
# Sent first whenever the style entry has an image: words alone cannot pin a studio's drawing style.
STYLE_REFERENCE_NOTE = (
    "The FIRST attached image is a style reference only: match its line art, cel shading, colouring and "
    "level of detail exactly, but do not copy its characters, poses, composition or setting."
)

# Each size says what fills the frame: a bare "close-up" came back as a medium-wide shot in 17 of
# 54 Conan v3 first frames (2026-10-30 QC dry run).
_SHOT_SIZE_WORDS = {
    "extreme_wide": "extreme wide shot: the whole place seen from far away, any figures very small",
    "wide": "wide shot: the whole room or place, every character full-body and small in the frame",
    "medium_wide": "medium-wide shot: characters from the knees up, the room around them visible",
    "medium": "medium shot: characters from the waist up",
    "medium_close_up": "medium close-up: head and chest fill the frame, the background partly visible",
    "close_up": "close-up: the face (or the object) fills most of the frame, very little background",
    "extreme_close_up": "extreme close-up: one detail (the eyes, a hand, a small object) fills the whole frame",
    "over_the_shoulder": "over-the-shoulder shot",
    "two_shot": "two-shot: two characters together in the frame",
}
_ANGLE_WORDS = {
    "eye_level": "eye-level camera",
    "low": "low angle: the camera looks up at the subject",
    "high": "high angle: the camera looks down at the subject",
    "overhead": "overhead: the camera looks straight down",
    "dutch": "dutch angle: the frame is tilted",
    "pov": "point of view of a character",
}
HANDS_ONLY_FRAMING = "only the hands and what they hold fill the frame; no face, head or shoulders are in the frame"
MASTER_FRAME_NOTE = (
    "Image {n} is the master frame of this place: the same room. Keep its furniture, the colours of its "
    "objects, its windows, doors and their positions exactly; the camera position, framing, time of day, "
    "weather and lighting follow this shot's description. It shows the place only: do not copy any person "
    "from it."
)


# Every attached image says what it is for. The location sheet used to go out with no word at all, and
# character and prop images with only "as in the attached reference images", so the model could take a
# sheet's camera, framing or layout for the shot's own (CineART set-design study, 2026-12-11).
_IDENTITY_NOTE = (
    "Image {n} is the identity reference of {name}: keep the face, hair, skin tone and outfit; do not copy "
    "its pose, framing, background or lighting. If it is a sheet of several views, draw {name} only once."
)
_SET_NOTE = (
    "Image {n} is the set reference of {name}: keep its walls, doors, windows, furniture and where they are; "
    "the camera position, framing, time of day and lighting follow this shot's description. It shows the "
    "place only: do not copy any person from it."
)
_LAYOUT_NOTE = (
    "Image {n} sets the layout of the place for this shot: keep its walls, doors, windows, furniture and where "
    "they are; the framing follows this shot's description. Do not copy any person from it."
)
_PROP_NOTE = (
    "Image {n} is the reference of {name}: keep its shape, colours and markings only; do not copy its "
    "background or framing."
)
_SET_VIEW_NOTE = (
    "Image {n} is the empty set seen from this shot's camera: the shot is taken from where this image was "
    "taken, looking the same way. Keep its walls, doors, windows, furniture and where they are; the framing "
    "follows this shot's size. Do not copy any person from it."
)
_POSE_NOTE = (
    "Image {n} shows a pose only: take the body pose and placement, not the face, hair, outfit or background."
)
_GROUP_NOTE = (
    "Image {n} is a group sheet of the cast: use it for how each character looks, not for where they stand "
    "or how they pose."
)


def _owner_name(asset_id: str, entries: Mapping[str, Any], entry_type: str) -> str:
    """Display name of the ``entry_type`` entry whose references hold ``asset_id`` ('' when none)."""
    for entry in entries.values():
        if getattr(entry, "entry_type", "") == entry_type and asset_id in (getattr(entry, "reference_asset_ids", None) or []):
            return _clean(entry.display_name)
    return ""


def _tagged_name(tag: str, entries: Mapping[str, Any]) -> str:
    entry = _entry_for(tag.split(":", 1)[1], entries)
    return _clean(entry.display_name) if entry is not None else tag.split(":", 1)[1]


def reference_role_notes(slots: Sequence[Any], entries: Mapping[str, Any], tags: Mapping[str, str]) -> str:
    """One line per attached image of a first frame, naming its position and what it is for.

    ``slots`` is the still selection (``reference_selection.Slot``); the style image keeps the note
    ``with_style_note`` puts first, so it is skipped here. ``tags`` are the operator images' roles.
    """
    lines: list[str] = []
    for n, slot in enumerate(slots, start=1):
        kind, asset_id = slot.slot_class, slot.asset_id
        if kind == "style":
            continue
        if kind == "scene_master":
            lines.append(MASTER_FRAME_NOTE.format(n=n))
        elif kind == "set_view":
            lines.append(_SET_VIEW_NOTE.format(n=n))
        elif kind == "character":
            entry = _entry_for(slot.character or "", entries)
            name = _clean(entry.display_name) if entry is not None else _owner_name(asset_id, entries, "character")
            lines.append(_IDENTITY_NOTE.format(n=n, name=name or "the character"))
        elif kind == "location":
            name = _owner_name(asset_id, entries, "location")
            lines.append(_SET_NOTE.format(n=n, name=name or "this place"))
        elif kind == "prop":
            name = _owner_name(asset_id, entries, "prop")
            lines.append(_PROP_NOTE.format(n=n, name=name or "the prop"))
        elif kind == "group":
            lines.append(_GROUP_NOTE.format(n=n))
        elif kind == "operator_shot":
            tag = tags.get(asset_id, "pose")
            if tag == "layout":
                lines.append(_LAYOUT_NOTE.format(n=n))
            elif tag.startswith("character:"):
                lines.append(_IDENTITY_NOTE.format(n=n, name=_tagged_name(tag, entries)))
            elif tag.startswith("prop:"):
                lines.append(_PROP_NOTE.format(n=n, name=_tagged_name(tag, entries)))
            else:
                lines.append(_POSE_NOTE.format(n=n))
    return "\n".join(lines)


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split()).strip(" .;")


def _style_line(style: Any | None, without: Sequence[str] = ()) -> str:
    """The style, name and palette; palette clauses naming any phrase in ``without`` are left out."""
    if style is None:
        return ""
    attrs = style.mutable_attributes or {}
    parts = [_clean(style.display_name), _clean(style.immutable_traits)]
    if attrs.get("color_palette"):
        palette = _clean(attrs["color_palette"])
        if without:
            clauses = [c.strip() for c in re.split(r"[;,]", palette)]
            palette = ", ".join(
                c for c in clauses if c and not any(w and w.lower() in c.lower() for w in without)
            )
        if palette:
            parts.append("palette: " + palette)
    return "; ".join(p for p in parts if p)


def style_reference_id(style: Any | None) -> str | None:
    """The style entry's first image, which every generated still is drawn to match."""
    refs = (getattr(style, "reference_asset_ids", None) or []) if style is not None else []
    return next((r for r in refs if r), None)


def with_style_reference(prompt: str, references: Sequence[str], style: Any | None) -> tuple[str, list[str]]:
    """Put the style image first and say what it is for. Nothing is cut: a caller whose images exceed
    the cap refuses the request (``OPERATOR_REFERENCES_EXCEED_BUDGET``, spec 6.4).

    The note is added to every prompt, built or operator-written, because the image is attached either way.
    """
    style_ref = style_reference_id(style)
    if style_ref is None:
        return prompt, list(references)
    refs = [style_ref, *(r for r in references if r != style_ref)]
    return f"{STYLE_REFERENCE_NOTE}\n{prompt}", refs


def with_style_note(prompt: str, references: Sequence[str], style: Any | None) -> str:
    """The style note, when the selection attached the style image (it comes first)."""
    style_ref = style_reference_id(style)
    return f"{STYLE_REFERENCE_NOTE}\n{prompt}" if style_ref and style_ref in references else prompt


def _negative_line(style: Any | None) -> str:
    if style is None:
        return ""
    terms = (style.mutable_attributes or {}).get("negative_constraints") or []
    return ", ".join(_clean(t) for t in terms if _clean(t))


# DNA fields that describe acting, not looks. In a reference sheet "acting: polite small bow" and
# "signature expression: relieved when smiling" drew a bowing boy with his eyes shut (2026-12-11).
_PERFORMANCE_FIELDS = re.compile(r"^(?:acting|signature expression|expression|diễn xuất|biểu cảm)\s*:", re.I)
# The film's palette may name a prop ("one brass gold accent on the house key"); copied into every
# character sheet, it hung the key on both characters (2026-12-11).
REFERENCE_PROPS_RULE = (
    "Draw only what the appearance and outfit above name. The style's palette may mention props of the "
    "film; none of them is on, held by or near this character unless named above."
)


def _reference_traits(traits: str) -> str:
    """The looks of a character for a reference sheet: the DNA without its acting and expression."""
    parts = [part.strip() for part in traits.split(";")]
    return "; ".join(part for part in parts if part and not _PERFORMANCE_FIELDS.match(part))


def bible_reference_prompt(entry: Any, style: Any | None, prop_names: Sequence[str] = ()) -> str:
    """One reference still for a character, location or prop of the Story Bible.

    ``prop_names``: the film's props. A character or location sheet leaves out palette clauses that
    name one: the palette's "accent on the house key" hung the key on both characters even with a
    sentence telling the model not to (2026-12-11)."""
    attrs = entry.mutable_attributes or {}
    name, traits = _clean(entry.display_name), _clean(entry.immutable_traits)
    if entry.entry_type == "character":
        lines = [
            f"Character reference sheet of {name}: a single full-body front view, standing upright in a neutral "
            "pose, arms relaxed at the sides, eyes open, calm neutral expression, the whole figure visible from "
            "head to shoes, plain light-gray studio background, even soft lighting, no other characters.",
            f"Appearance: {_reference_traits(traits)}.",
        ]
        if attrs.get("current_outfit"):
            lines.append(f"Outfit: {_clean(attrs['current_outfit'])}.")
        lines.append(REFERENCE_PROPS_RULE)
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
    style_line = _style_line(style, prop_names if entry.entry_type != "prop" else ())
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


# Quoted text in a prop definition is writing on it (a ticket's "21:47"). Drawn into the opening frame,
# it gave away the shot's reveal before it happened (2026-12-05 A/B run): kept only when the opening says so.
_QUOTED = QUOTED_WRITING
NOT_READABLE_YET = "(not readable in this frame)"
# The composition describes the whole shot: in 2026-12-05 runs a first frame drew Hana already out of a
# door the shot opens on, because the composition said she steps out of it.
OPENING_ONLY_RULE = (
    "Draw only the opening moment above: the composition places people and things for the whole shot, "
    "and any action it names (stepping out, turning, revealing) happens later and is not drawn yet."
)


def _without_unshown_writing(text: str, opening: str) -> str:
    return _QUOTED.sub(lambda m: m.group(0) if m.group(0).strip('"“”「」') in opening else NOT_READABLE_YET, text)


def unseen_cast(shot: Any, entries: Mapping[str, Any]) -> set[str]:
    """Codes of the cast that are not in the shot's opening frame at all, though not entering later:
    the opening keeps them out of frame, or an insert of hands never names them."""
    explicit = _clean(getattr(shot, "first_frame_prompt", ""))
    opening = explicit or _clean(getattr(shot, "action_start", ""))
    if not opening:
        return set()
    cast = [(c, _clean(entries[c].display_name)) for c in shot.subject_codes or [] if _entry_for(c, entries) is not None]
    unseen = {c for c, name in cast if c in out_of_frame(cast, opening) and not present_in(opening, name, c)}
    if is_partial_view(_clean(shot.composition)) or is_partial_view(explicit):
        unseen |= unnamed_in_insert(cast, [opening, _clean(shot.action), _clean(shot.composition)])
    beats = [b.strip() for b in re.split(r"\s*;\s*", _clean(shot.action)) if b.strip()]
    return unseen - set(entering_characters(cast, beats, opening))


def shot_first_frame_prompt(
    shot: Any, entries: Mapping[str, Any], style: Any | None, continuity_state: str = "",
    screen_direction: str = "", previous_end: str = "", *, views: Mapping[str, str] | None = None,
    prop_states: Mapping[str, str] | None = None, dna_blocks: Mapping[str, str] | None = None,
    set_camera: str | None = None,
) -> str:
    """The still that opens ``shot``: its explicit first-frame prompt, or one built from its fields.

    ``set_camera`` = the camera sentence of the shot's set camera (services/set_design.py), which
    names every wall once relative to the camera; it replaces the location's own layout text, which
    may be written for one camera ("screen-left", "behind the camera") and won over the view on
    reverse shots (P0).

    The built prompt names every cast member with their locked look and the shot's outfit, so
    the image model sees the same descriptions as the reference images it receives. ``views``,
    ``prop_states`` (by prop definition) and ``dna_blocks`` come from the shot state
    (``services/shot_context.py``); left empty, the prompt is the pre-1B text.
    """
    views = views or {}
    prop_states = prop_states or {}
    dna_blocks = dna_blocks or {}
    explicit = _clean(getattr(shot, "first_frame_prompt", ""))
    lines: list[str] = []
    # A hands-only insert: "close-up: the face (or the object) fills most of the frame" drew Akira's
    # face into a hands-only shot on the post-fix real run (2026-12-05), and the video kept it.
    hands_only = is_partial_view(_clean(shot.composition)) or is_partial_view(explicit)
    size_words = _SHOT_SIZE_WORDS.get(shot.shot_size or "", _clean(shot.shot_size).replace("_", " "))
    if hands_only and size_words:
        size_words = f"{size_words.split(':', 1)[0]}: {HANDS_ONLY_FRAMING}"
    framing = ", ".join(
        p for p in (
            size_words,
            _ANGLE_WORDS.get(shot.camera_angle or "", _clean(shot.camera_angle).replace("_", " ")),
        ) if p
    )
    if explicit:
        lines.append(f"Opening frame of a film shot: {explicit}.")
    else:
        start = _clean(shot.action_start) or _clean(shot.action)
        lines.append(f"Opening frame of a film shot, a single still image: {start}.")
    if framing:
        lines.append(f"Framing: {framing}.")
    # Shots were drawn one by one with nothing of the shot before them: say where it left off.
    if _clean(previous_end):
        lines.append(
            f"This shot follows a cut from the previous shot of the scene, which ended with: {_clean(previous_end)}. "
            "Keep the props, positions and state it left, seen from this shot's camera; anyone not listed "
            "for this shot is off-screen. Where this shot's opening differs (someone or something out of frame, "
            "an action that has not happened yet), draw the opening."
        )
    if _clean(shot.composition):
        lines.append(f"Composition: {_clean(shot.composition)}.")
        lines.append(OPENING_ONLY_RULE)
    # Side and facing carried from earlier shots of the scene: flipped sides between cuts were the
    # most frequent pipeline failure.
    opening_text = explicit or _clean(shot.action_start)
    beats = [b.strip() for b in re.split(r"\s*;\s*", _clean(shot.action)) if b.strip()]
    cast_names = [(c, _clean(entries[c].display_name)) for c in shot.subject_codes or [] if _entry_for(c, entries) is not None]
    # Someone the action brings in later is not in the opening frame: listed among the people in it,
    # Hana was drawn already outside the door she was to come out of (2026-12-10).
    entering = entering_characters(cast_names, beats, opening_text) if opening_text else {}
    # Someone the opening keeps out of frame, or an insert of hands never names, is not drawn at all.
    unseen = unseen_cast(shot, entries)
    if entering or unseen:
        screen_direction = for_cast(
            screen_direction, [c for c in cast_names if c[0] not in entering and c[0] not in unseen], cast_names
        )
    if screen_direction_sentence(screen_direction):
        lines.append(screen_direction_sentence(screen_direction))
    emotion = _clean(getattr(shot, "emotion", ""))
    if emotion:
        lines.append(f"Emotion and expression: {emotion}.")
    outfits = shot.outfit_overrides or {}
    for code, beat in entering.items():
        lines.append(
            f"{_clean(entries[code].display_name)} is not in this frame yet: they come in later ({beat}). "
            "Draw the place they come from as it is before that: a door stays closed, nobody stands in it."
        )
    for code in shot.subject_codes or []:
        if code in unseen and _entry_for(code, entries) is not None:
            lines.append(f"{_clean(entries[code].display_name)} is outside this frame: no part of them is drawn.")
    for code in shot.subject_codes or []:
        entry = _entry_for(code, entries)
        if entry is None or code in entering or code in unseen:
            continue
        if dna_blocks.get(code):
            lines.append(f"{dna_blocks[code]}.")
            continue
        outfit = _clean(outfits.get(code)) or _clean((entry.mutable_attributes or {}).get("current_outfit"))
        look = _clean(entry.immutable_traits)
        line = f"{_clean(entry.display_name)}: {look}"
        if outfit:
            line += f"; wearing {outfit}"
        if views.get(code):
            line += f"; {views[code]}"
        lines.append(line + ".")
    location = _entry_for(shot.location_code or "", entries)
    if location is not None:
        if set_camera:
            lines.append(f"Setting, {_clean(location.display_name)}: {set_camera}")
        else:
            lines.append(f"Setting, {_clean(location.display_name)}: {_clean(location.immutable_traits)}.")
        # The place keeps one light, word for word, in every shot; the shot's own lighting is added on
        # top instead of replacing it, so the light of a room does not change from shot to shot
        # (CineART set-design study, 2026-12-11). The full video prompt already carries both.
        shot_light = _clean(getattr(shot, "lighting", ""))
        place_light = _clean((location.mutable_attributes or {}).get("lighting_rule"))
        if shot_light:
            lines.append(f"Lighting: {shot_light}.")
        if place_light and place_light.casefold() not in shot_light.casefold():
            lines.append(
                f"The place's own light stays the same (its direction and colours): {place_light}."
                if shot_light else f"Lighting: {place_light}."
            )
        lighting = " ".join(p for p in (shot_light, place_light) if p)
        if location_is_interior(
            location.display_name, location.immutable_traits,
            (location.mutable_attributes or {}).get("space"),
        ):
            lines.append(INTERIOR_WEATHER_RULE)
        elif sheltered_and_wet(
            f"{_clean(location.display_name)} {_clean(location.immutable_traits)}",
            " ".join([lighting, _clean(location.immutable_traits), _clean(shot.action), opening_text,
                      _clean(continuity_state), _clean((location.mutable_attributes or {}).get("time_of_day"))]),
        ):
            lines.append(SHELTER_WEATHER_RULE)
    elif _clean(getattr(shot, "lighting", "")):
        lines.append(f"Lighting: {_clean(shot.lighting)}.")
    opening = explicit or _clean(shot.action_start) or _clean(shot.action)
    shot_props = [(c, _clean(entries[c].display_name)) for c in shot.prop_codes or [] if _entry_for(c, entries) is not None]
    hidden = hidden_props(shot_props, _clean(shot.action), opening_text) if opening_text else {}
    coming = props_coming_in(shot_props, entering, dict(cast_names))
    outside = out_of_frame(shot_props, opening_text)
    for code in shot.prop_codes or []:
        prop = _entry_for(code, entries)
        if prop is not None and code in outside:
            lines.append(
                f"Prop, {_clean(prop.display_name)}: not visible in this frame (the opening keeps it out of view); "
                "at most its light or shadow reaches in."
            )
            continue
        if prop is not None and code in coming:
            lines.append(f"Prop, {_clean(prop.display_name)}: not in this frame; it comes in later with {coming[code]}.")
            continue
        if prop is not None and code in hidden:
            lines.append(f"Prop, {_clean(prop.display_name)}: not visible in this frame; it is hidden {hidden[code]}.")
            continue
        if prop is not None:
            state = f"; {prop_states[code]}" if prop_states.get(code) else ""
            traits = _without_unshown_writing(_clean(prop.immutable_traits), opening)
            lines.append(f"Prop, {_clean(prop.display_name)}: {traits}{state}.")
    # Props a cast member holds at the start although the shot does not list them (spec 8.3).
    for code, state in prop_states.items():
        if code in (shot.prop_codes or []):
            continue
        prop = _entry_for(code, entries)
        label = _clean(prop.display_name) if prop is not None else code.split(".")[-1].replace("_", " ")
        details = f"{_without_unshown_writing(_clean(prop.immutable_traits), opening)}; " if prop is not None else ""
        lines.append(f"Prop, {label}: {details}{state}.")
    # Facts carried from earlier shots of the scene (a broken door, a prop in a pocket).
    if _clean(continuity_state):
        lines.append(f"State that must hold: {_clean(continuity_state)}.")
    style_line = _style_line(style)
    if style_line:
        lines.append(f"Style: {style_line}.")
    # The master frame and the previous shot's end name other people; a close-up of one character
    # came back with three (2026-10-30), so the cast is closed explicitly.
    names = [_clean(entries[c].display_name) for c in shot.subject_codes or []
             if _entry_for(c, entries) is not None and c not in entering and c not in unseen]
    if names and hands_only:
        lines.append(f"Only the hands of {', '.join(names)} are in the frame; no face or head appears. Nobody else appears.")
    else:
        lines.append(
            f"Only these characters are in the frame: {', '.join(names)}. Nobody else appears." if names
            else "No people are in the frame."
        )
    lines.append(
        "Keep each character's skin tone, sleeves and outfit exactly as in the attached reference images."
        if hands_only else "Keep every character's face, hair and outfit exactly as in the attached reference images."
    )
    # The image request has no negative field, so the style's negatives are written into the prompt.
    negative = _negative_line(style)
    lines.append(f"Avoid: {negative}, text, captions, watermark." if negative else "No text, captions or watermark.")
    return "\n".join(lines)
