"""Quality check of a generated first frame against the Story Bible, by a vision-capable chat model.

The chat model gets the frame, one reference image per cast member and the shot's locked text
(identity, expected framing, continuity state, emotion) and answers in JSON. Pure functions, so the
prompt and the verdict rules are testable without a provider. Probe: muse-chat read the images and
told a present, matching character from an absent one (2026-10-30).
"""
from __future__ import annotations

import json
import re
from collections.abc import Collection, Mapping, Sequence
from typing import Any

from muse_orchestrator.services.character_prompt import dna_look
from muse_orchestrator.services.continuity_state import parse_state
from muse_orchestrator.services.prop_states import ShotProps, definition_of, prop_state_text, shot_prop_states
from muse_orchestrator.services.screen_direction import FACINGS, is_partial_view, parse_direction, subject_key_for
from muse_orchestrator.services.set_design import SetCamera, SetDesign, camera_view_items, find_camera, stored_set
from muse_orchestrator.services.shot_logic import (
    entering_characters, hidden_props, out_of_frame, present_in, props_coming_in, unnamed_in_insert,
)

# The frame plus three references: the gateway attaches at most four images.
MAX_QC_REFERENCES = 3
QC_VERDICTS = ("pass", "review")
SCREEN_SIDES = ("left", "center", "right", "absent")
QC_FACINGS = (*FACINGS, "unknown")
# Version 2 checks the frame item by item (a checklist built from the shot's text, the expected
# shot size and camera angle, the set) instead of asking for one "framing_ok": the one-word
# judgement passed frames with the wrong size, a missing prop or another set (2026-10-30 dry run).
# Version 3 adds the identity group of the character rules (step 1D, ``apply_identity``).
# Version 4 adds strict [props] checklist items for who holds each prop, where it lies, or that it
# is not visible yet at the shot's opening (2026-12-18: shot 1.5 passed with OLD_BOOK in Khang's
# hands after shot 1.4 handed it to Mai Linh).
QC_VERSION = 4
SHOT_SIZE_ORDER = ("extreme_wide", "wide", "medium_wide", "medium", "medium_close_up", "close_up", "extreme_close_up")
CAMERA_ANGLES = ("eye_level", "low", "high", "overhead", "dutch", "pov")

# Words shown to the user in QC issues (the Studio UI is Vietnamese-first, like the lint messages);
# the values themselves stay in the verdict's structured fields.
_SIZE_WORDS = {
    "extreme_wide": "toàn cảnh rộng", "wide": "toàn cảnh", "medium_wide": "trung cảnh rộng",
    "medium": "trung cảnh", "medium_close_up": "cận trung", "close_up": "cận cảnh",
    "extreme_close_up": "đặc tả",
}
_ANGLE_WORDS = {
    "eye_level": "ngang tầm mắt", "low": "góc thấp", "high": "góc cao", "overhead": "từ trên xuống",
    "dutch": "góc nghiêng", "pov": "góc nhìn nhân vật",
}
_SIDE_WORDS = {"left": "bên trái màn hình", "right": "bên phải màn hình"}
_FACING_WORDS = {"left": "nhìn sang trái", "right": "nhìn sang phải", "camera": "nhìn vào máy", "away": "quay lưng"}
_SIZE_TOLERANCE = 1


def _clauses(text: str, *, commas: bool = True) -> list[str]:
    """Split on ';' (and on ',' outside parentheses): one checklist item per clause."""
    items: list[str] = []
    for part in (text or "").split(";"):
        if not commas:
            items.append(part)
            continue
        depth, start = 0, 0
        for i, ch in enumerate(part):
            depth += ch == "("
            depth -= ch == ")"
            if ch == "," and depth <= 0:
                items.append(part[start:i])
                start = i + 1
        items.append(part[start:])
    return [c for c in (_clean(i) for i in items) if len(c.split()) >= 2]


def qc_location(
    shot: Any, entries: Mapping[str, Any], master_frame: str | None = None
) -> tuple[str, Any, str | None] | None:
    """``(code, entry, reference asset id or None)`` of the shot's set, when the Story Bible has it.

    The scene's master frame, when there is one, is the reference: it shows the place as this
    scene really has it, and the shot's frame must match it rather than the generic set sheet.
    """
    entry = entries.get(shot.location_code or "")
    if entry is None:
        return None
    refs = [r for r in entry.reference_asset_ids or [] if r]
    return (shot.location_code, entry, master_frame or (refs[0] if refs else None))


_LEADING_ARTICLE = re.compile(r"^(?:one|a|an|the)\s+", re.I)


def _prop_label(definition: str, entries: Mapping[str, Any], suffix: str = "") -> str:
    """Visual label for a prop, e.g. ``the thick old book with a dark green cloth cover (OLD_BOOK)``."""
    base, entry = definition_of(definition), entries.get(definition_of(definition))
    code = (base.split(".", 1)[1] if "." in base else base.removeprefix("prop_")).upper()
    desc = ""
    if entry is not None and getattr(entry, "entry_type", "") == "prop":
        traits = _clean(getattr(entry, "immutable_traits", ""))
        desc = _LEADING_ARTICLE.sub("", _clean(traits.split(";", 1)[0]) if traits else _clean(getattr(entry, "display_name", "")).lower())
    desc = desc or base.removeprefix("prop_").split(".")[-1].replace("_", " ")
    desc = desc[:90].rsplit(" ", 1)[0].rstrip(",;:") if len(desc) > 90 else desc
    return f"the {desc} ({code}{suffix})" if code else f"the {desc}"


def _match_prop(subject: str, known: Sequence[str], entries: Mapping[str, Any]) -> str | None:
    def key(text: str) -> str:
        return re.sub(r"[\s_-]+", "_", _clean(text).casefold()).strip("_")

    target = key(subject)
    for code in known if target else ():
        base, entry = definition_of(code), entries.get(definition_of(code))
        names = {key(base), key(base.removeprefix("prop_"))}
        if entry is not None and getattr(entry, "display_name", ""):
            names.add(key(entry.display_name))
        if target in names:
            return base
    return None


def _structured_prop_item(
    label: str, state: Any, names: Mapping[str, str], *, sole: bool, off_screen: bool, hands_only: bool
) -> str:
    kind, holder = getattr(state, "state", ""), getattr(state, "holder", None)
    who = names.get(holder or "", (holder or "").removeprefix("char_").replace("_", " ").title())
    all_names = {**({holder: who} if holder else {}), **names}
    placement = getattr(state, "placement", None)
    part, side = (placement.body_part, placement.side) if placement is not None else ("", "")
    if kind == "stored":
        where = f" in {_clean(state.container)}" if _clean(getattr(state, "container", "")) else ""
        return f"{label} is stored{where} (not visible yet); must not appear in view or in anyone's hands"
    if kind == "on_surface":
        surface = _clean(getattr(state, "surface", ""))
        if not surface or surface.lower() == "unknown":
            return ""
        note = " (may be out of frame in this hands-only framing)" if hands_only else ""
        return f"{label} lies {prop_state_text(state, all_names)}{note}" + ("; nobody holds it" if sole else "")
    if kind not in ("in_hand", "worn", "carried", "handed_to") or not holder:
        return ""
    if kind == "carried" and part == "pocket":
        return f"{label} is carried in {who}'s pocket (not visible yet); nobody else holds it"
    if off_screen:
        return f"{label} is with {who}, who is off-screen in this framing (out of frame); nobody in the frame holds it"
    if hands_only and kind in ("worn", "carried") and part not in ("hand", "wrist"):
        return f"{label} is with {who} (out of frame in this hands-only framing); nobody holds it in hand"
    where = f"in {who}'s hands" if kind in ("in_hand", "handed_to") and side not in ("left", "right") else prop_state_text(state, all_names)
    return f"{label} is {where}" + ("; nobody else holds it" if sole else "") if where else ""


def _prop_checks(
    shot: Any, continuity_facts: Sequence[tuple[str, str]],
    entries: Mapping[str, Any] | None, prop_states: ShotProps | Mapping[str, Any] | None,
) -> tuple[list[str], set[int]]:
    """Strict opening-frame [props] items from structured prop states, carried ``Liên tục`` prop
    facts and opening visibility (``services/shot_logic.py``). Returns ``(items, consumed)``."""
    entries = entries or {}
    characters = {c: _clean(e.display_name) or c for c, e in entries.items() if getattr(e, "entry_type", "") == "character"}
    cast_known, subject_codes = hasattr(shot, "subject_codes"), list(getattr(shot, "subject_codes", None) or [])
    composition, explicit = _clean(getattr(shot, "composition", "")), _clean(getattr(shot, "first_frame_prompt", ""))
    opening, action = explicit or _clean(getattr(shot, "action_start", "")), _clean(getattr(shot, "action", ""))
    hands_only = is_partial_view(composition) or is_partial_view(explicit)

    cast_pairs = [(c, characters.get(c, c.removeprefix("char_").replace("_", " ").title())) for c in subject_codes]
    entering = entering_characters(cast_pairs, [b.strip() for b in action.split(";") if b.strip()], opening) if (opening and cast_pairs) else {}
    unseen = ({c for c, n in cast_pairs if c in out_of_frame(cast_pairs, opening) and not present_in(opening, n, c)}
              if opening and cast_pairs else set())
    if hands_only and cast_pairs:
        unseen |= unnamed_in_insert(cast_pairs, [opening, action, composition])
    visible = {c for c in subject_codes if c not in (unseen | set(entering))}

    shot_props = list(getattr(shot, "prop_codes", None) or [])
    known = list(dict.fromkeys([*shot_props, *(c for c, e in entries.items() if getattr(e, "entry_type", "") == "prop")]))
    pairs = [(c, _clean(getattr(entries.get(c), "display_name", "")) or c.removeprefix("prop_").replace("_", " ").title())
             for c in shot_props]
    items, covered, consumed = [], set(), set()

    coming = props_coming_in(pairs, entering, dict(cast_pairs)) if pairs else {}
    hidden = hidden_props(pairs, action, opening) if (pairs and opening) else {}
    outside = out_of_frame(pairs, opening) if (pairs and opening) else set()
    for code in shot_props:
        label = _prop_label(code, entries)
        msg = (
            f"{label} is not visible yet (comes in later with {coming[code]}); must not appear in this frame" if code in coming
            else f"{label} is hidden {hidden[code]} (not visible yet); must not appear in view or in anyone's hands" if code in hidden
            else f"{label} is not visible yet (hidden or out of frame in the opening); must not appear in this frame" if code in outside
            else ""
        )
        if msg:
            items.append(msg)
            covered.add(code)

    if prop_states is not None:
        from_timeline = isinstance(prop_states, ShotProps)
        opening_map = (shot_prop_states(prop_states, opening=True) if from_timeline
                       else {k: v for k, v in prop_states.items() if v is not None and getattr(v, "state", None) != "destroyed"})
        own_ids, owners = (set(prop_states.own), prop_states.owners) if from_timeline else (set(opening_map), {})
        defs = [definition_of(iid) for iid in opening_map]
        for iid in sorted(opening_map):
            state, definition = opening_map[iid], definition_of(iid)
            if definition in covered or (from_timeline and state.state == "worn" and definition not in shot_props
                                         and iid not in own_ids and state.holder == owners.get(iid)):
                continue
            sole = defs.count(definition) == 1
            item = _structured_prop_item(
                _prop_label(definition, entries, "" if sole or "#" not in iid else f"#{iid.split('#', 1)[1]}"),
                state, characters, sole=sole,
                off_screen=bool(state.holder and cast_known and state.holder not in visible), hands_only=hands_only,
            )
            if item:
                items.append(item)
                covered.add(definition)

    for idx, (subject, state_text) in enumerate(continuity_facts):
        prop_code = _match_prop(subject, known, entries) if state_text else None
        if prop_code is None:
            continue
        consumed.add(idx)
        if prop_code in covered:
            continue
        label, cleaned = _prop_label(prop_code, entries), _clean(state_text)
        name = _clean(getattr(entries.get(prop_code), "display_name", "")) or prop_code.removeprefix("prop_").replace("_", " ")
        named = [c for c, n in characters.items() if n and re.search(rf"(?<!\w){re.escape(n.casefold())}(?!\w)", cleaned.casefold())]
        if out_of_frame([(prop_code, name)], f"{name} is {cleaned}"):
            note = "" if "not visible" in cleaned.lower() else " (not visible yet)"
            items.append(f"{label} is {cleaned}{note}; must not appear in view or in anyone's hands")
        elif len(named) == 1 and cast_known and named[0] not in visible:
            items.append(f"{label} is {cleaned} ({characters[named[0]]} is off-screen in this framing, so it is out of frame; nobody in the frame holds it)")
        elif len(named) == 1:
            items.append(f"{label} is {cleaned}; nobody else holds it")
        else:
            note = " (may be out of frame in this hands-only framing)" if hands_only else ""
            items.append(f"{label} is {cleaned}{note}; nobody holds it")
        covered.add(prop_code)

    return items, consumed


def qc_checklist(
    shot: Any,
    continuity_state: str = "",
    location: Any | None = None,
    previous_end: str = "",
    *,
    entries: Mapping[str, Any] | None = None,
    prop_states: ShotProps | Mapping[str, Any] | None = None,
) -> list[dict[str, str]]:
    """The items the frame is checked against, each in a group (framing, opening, props,
    continuity, previous, set)."""
    checks = [{"group": "framing", "item": c} for c in _clauses(shot.composition)]
    checks += [{"group": "opening", "item": c} for c in _clauses(getattr(shot, "action_start", ""), commas=False)]
    continuity_facts = parse_state(continuity_state)
    prop_items, consumed = _prop_checks(shot, continuity_facts, entries, prop_states)
    checks += [{"group": "props", "item": c} for c in prop_items]
    remaining_continuity = [
        _clean(f"{subject}: {state}" if state else subject)
        for idx, (subject, state) in enumerate(continuity_facts)
        if idx not in consumed
    ]
    checks += [{"group": "continuity", "item": c} for c in remaining_continuity if len(c.split()) >= 2]
    if _clean(previous_end):
        checks.append({"group": "previous", "item": f"consistent with how the previous shot ended: {_clean(previous_end)}"})
    if location is not None:
        camera = _set_camera(shot, location)
        # From a set camera: what that camera sees, side by side; the location's own layout text may
        # be written for another camera and would fail a correct reverse shot.
        items = camera_view_items(*camera) if camera is not None else _clauses(location.immutable_traits, commas=False)
        checks += [{"group": "set", "item": c} for c in items]
    return checks[:24]


def _set_camera(shot: Any, location: Any) -> tuple[SetDesign, SetCamera] | None:
    state = getattr(shot, "shot_state", None)
    camera_id = state.get("set_camera") if isinstance(state, Mapping) else None
    design = stored_set(getattr(location, "mutable_attributes", None)) if camera_id else None
    camera = find_camera(design, camera_id)
    return (design, camera) if design is not None and camera is not None else None


def qc_images(
    cast: Sequence[tuple[str, Any, str | None]], location: tuple[str, Any, str | None] | None,
    master_frame: str | None = None,
) -> list[tuple[str, str]]:
    """``(label, asset id)`` of the reference images, in the order they follow the frame.

    A scene master frame comes right after the frame (it carries the set), then the cast.
    """
    images: list[tuple[str, str]] = []
    if master_frame:
        images.append(("the master frame of this place (the same room; camera, time of day and lighting may differ)", master_frame))
    images += [(f"{_clean(entry.display_name)} ({code})", ref) for code, entry, ref in cast if ref]
    if not master_frame and location is not None and location[2]:
        images.append((f"the set {_clean(location[1].display_name)}", location[2]))
    return images[:MAX_QC_REFERENCES]
_JSON_OBJECT = re.compile(r"\{.*\}", re.DOTALL)


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split()).strip(" .;")


def qc_cast(shot: Any, entries: Mapping[str, Any]) -> list[tuple[str, Any, str | None]]:
    """``(code, entry, reference asset id or None)`` for each known cast member, in shot order."""
    cast = []
    for code in shot.subject_codes or []:
        entry = entries.get(code)
        if entry is None:
            continue
        refs = [r for r in entry.reference_asset_ids or [] if r]
        cast.append((code, entry, refs[0] if refs else None))
    return cast


def qc_expected_directions(
    cast: Sequence[tuple[str, Any, str | None]], screen_direction: str
) -> dict[str, tuple[str | None, str | None]]:
    """``{code: (side, facing)}`` the screen direction states for each cast member."""
    direction = parse_direction(screen_direction)
    expected: dict[str, tuple[str | None, str | None]] = {}
    for code, entry, _ref in cast:
        key = subject_key_for(code, str(entry.display_name or ""), direction)
        if key is not None and (direction[key][1] or direction[key][2]):
            expected[code] = (direction[key][1], direction[key][2])
    return expected


def qc_selected_images(selection: Any, entries: Mapping[str, Any], location: tuple[str, Any, str | None] | None) -> list[tuple[str, str]]:
    """``(label, asset id)`` of a check's reference selection (spec 6.4, checks), in its order."""
    images: list[tuple[str, str]] = []
    for slot in selection.slots:
        if slot.slot_class == "scene_master":
            label = "the master frame of this place (the same room; camera, time of day and lighting may differ)"
        elif slot.slot_class == "set_view":
            label = "the empty set seen from this shot's camera (the same place and camera position; nobody in it)"
        elif slot.slot_class == "location" and location is not None:
            label = f"the set {_clean(location[1].display_name)}"
        else:
            entry = entries.get(slot.character or "")
            label = f"{_clean(entry.display_name)} ({slot.character})" if entry is not None else str(slot.character)
        images.append((label, slot.asset_id))
    return images


def qc_prompt(
    shot: Any, cast: Sequence[tuple[str, Any, str | None]], continuity_state: str = "",
    screen_direction: str = "", location: tuple[str, Any, str | None] | None = None,
    previous_end: str = "", master_frame: str | None = None, images: Sequence[tuple[str, str]] | None = None,
    *, entries: Mapping[str, Any] | None = None, prop_states: ShotProps | Mapping[str, Any] | None = None,
) -> str:
    """The instruction; the images follow it: the frame first, then ``images`` (by default
    ``qc_images``) in order."""
    images = list(images) if images is not None else qc_images(cast, location, master_frame)
    lines = [
        "You are a strict continuity supervisor checking one AI-generated anime frame against the film's script "
        "and Story Bible. Judge only what you can see in the frame.",
        "Image 1 is the shot frame." + (
            " The next images are references, in this order: "
            + "; ".join(f"image {i + 2} = {label}" for i, (label, _ref) in enumerate(images))
            + "." if images else ""
        ),
        "Characters that must appear, with their locked look:",
    ]
    for code, entry, _ref in cast:
        # A ready DNA version-2 profile replaces the version-1 text, which still said "dark brown hair"
        # and "light blue shorts" for Conan and failed the approved grey shorts (2026-10-31).
        dna = dna_look(entry.mutable_attributes)
        own_look, own_outfit = dna or (entry.immutable_traits, (entry.mutable_attributes or {}).get("current_outfit"))
        outfit = _clean((shot.outfit_overrides or {}).get(code)) or _clean(own_outfit)
        look = _clean(own_look)
        lines.append(f"- {code} ({_clean(entry.display_name)}): {look}" + (f"; outfit: {outfit}" if outfit else ""))
    if not cast:
        lines.append("- none (no character should be in the frame)")
    if _clean(shot.composition):
        lines.append(f"Expected framing and screen positions: {_clean(shot.composition)}.")
    if _clean(getattr(shot, "action_start", "")):
        lines.append(f"Expected opening state: {_clean(shot.action_start)}.")
    expected = qc_expected_directions(cast, screen_direction)
    if expected:
        lines.append("Expected screen direction (screen side, and where the character looks or moves):")
        for code, (side, facing) in expected.items():
            lines.append(f"- {code}: " + ", ".join(
                part for part in (f"screen-{side}" if side else "", f"facing {facing}" if facing else "") if part
            ))
    if _clean(getattr(shot, "emotion", "")):
        lines.append(f"Expected emotion: {_clean(shot.emotion)}.")
    lines.append(
        f"Expected shot size: {_clean(shot.shot_size)}; expected camera angle: {_clean(shot.camera_angle)}. "
        f"Report the size you see as one of {', '.join(SHOT_SIZE_ORDER)} and the angle as one of "
        f"{', '.join(CAMERA_ANGLES)}."
    )
    checklist = qc_checklist(
        shot, continuity_state, location[1] if location else None, previous_end,
        entries=entries, prop_states=prop_states,
    )
    if checklist:
        has_props = any(c["group"] == "props" for c in checklist)
        lines.append(
            "Checklist. For EVERY numbered item, first write what you actually see in image 1 for it, then "
            "ok = true only when it is clearly visible and correct; missing, different or unclear is false."
            + (
                " For [props] items: verify who holds each prop and where it is; ok = false if held by the "
                "wrong person, duplicated, missing when it should be visible, or visible when it should be "
                "hidden/not visible yet (unless the item itself states it is out of frame in this framing)."
                if has_props else ""
            )
            + " Exception, [set], [previous] and [continuity] items: ok = false only when that part is visible and contradicts "
            "the description" + (
                " (or the master frame)" if any("master frame" in label for label, _ in images)
                else " (or the empty set seen from this camera)" if any("empty set" in label for label, _ in images)
                else ""
            )
            + "; a part out of view, hidden or too small to judge is ok = true."
        )
        lines += [f"{i}. [{c['group']}] {c['item']}" for i, c in enumerate(checklist, 1)]
    lines.append(
        "Answer ONLY with JSON, no prose: "
        '{"characters": [{"code": "<CODE>", "present": true|false, '
        '"matches_reference": true|false, "screen_side": "left"|"center"|"right"|"absent", '
        '"facing": "left"|"right"|"camera"|"away"|"unknown", "notes": "..."}], '
        '"shot_size_seen": "...", "camera_angle_seen": "...", '
        '"checks": [{"n": 1, "seen": "...", "ok": true|false}], '
        '"issues": [{"text": "...", "severity": "major" | "minor"}]}. '
        "One entry per listed character. matches_reference compares face, hair and outfit with the reference "
        "sheet (or the locked look when there is no sheet). screen_side is where the character stands in "
        "the frame as the viewer sees it; facing is the screen side their face and eyes point to (camera when "
        "they look at the viewer, away when we see their back); use 'unknown' when you cannot tell, never a "
        "guess. List in issues every other problem you see. major = a viewer would notice a break between shots: "
        "a wrong, extra or missing character or prop, a set element of another colour, shape or place than the "
        "references. minor = a small detail that is hidden, cropped or unclear. Do NOT report: the shot size or "
        "camera angle (compared separately), set dressing the set text does not mention unless it contradicts "
        "it, or something the script itself places out of view (a hand held behind the back). "
        "One checks entry per checklist item."
    )
    return "\n".join(lines)


def _bool(value: Any) -> bool:
    return value is True or (isinstance(value, str) and value.strip().lower() == "true")


def parse_verdict(
    reply: str, cast_codes: Sequence[str],
    expected: Mapping[str, tuple[str | None, str | None]] | None = None,
    checklist: Sequence[Mapping[str, str]] | None = None,
    shot: Any | None = None,
    without_reference: Collection[str] = (),
) -> dict[str, Any]:
    """Normalise the model's JSON; a reply without usable JSON raises ValueError.

    ``without_reference``: cast members no identity image was sent for (``text_only``); the check
    cannot say they match or not (spec 13.2), so their ``matches_reference`` is null and ignored.

    ``pass`` is kept only when every listed character is reported present and matching and the
    framing, continuity and direction checks hold: the model's word alone is not trusted. The
    reported side and facing are also compared with ``expected`` (``qc_expected_directions``)
    here, so a mirrored character fails even when the model calls the frame fine.

    With a ``checklist`` (``qc_checklist``) the framing and continuity are decided here from the
    item-by-item answers, a missing answer counting as failed, and from the shot size and camera
    angle the model reports for ``shot``.
    """
    match = _JSON_OBJECT.search(reply or "")
    if match is None:
        raise ValueError("The QC reply has no JSON object.")
    try:
        data = json.loads(match.group(0))
    except json.JSONDecodeError as exc:
        raise ValueError("The QC reply is not valid JSON.") from exc
    if not isinstance(data, dict):
        raise ValueError("The QC reply is not a JSON object.")
    reported = {}
    for item in data.get("characters") or []:
        if isinstance(item, dict) and isinstance(item.get("code"), str):
            reported[item["code"].strip()] = item
    characters = []
    for code in cast_codes:
        item = reported.get(code, {})
        side = str(item.get("screen_side") or "absent").strip().lower()
        facing = str(item.get("facing") or "unknown").strip().lower()
        characters.append({
            "code": code,
            "present": _bool(item.get("present")),
            "matches_reference": None if code in without_reference else _bool(item.get("matches_reference")),
            "screen_side": side if side in SCREEN_SIDES else "absent",
            "facing": facing if facing in QC_FACINGS else "unknown",
            "notes": _clean(item.get("notes"))[:500],
        })
    issues: list[str] = []
    minor_issues: list[str] = []
    major_reported = False
    for raw in (data.get("issues") or [])[:20]:
        text = _clean(raw.get("text") if isinstance(raw, dict) else raw)[:500]
        if not text:
            continue
        # Checklist answers mark severity; a plain string (version 1) is kept as an issue.
        if checklist is not None and not (isinstance(raw, dict) and str(raw.get("severity", "")).lower() == "major"):
            minor_issues.append(text)
            continue
        major_reported = major_reported or checklist is not None
        issues.append(text)
    framing_ok = _bool(data.get("framing_ok", checklist is not None))
    continuity_ok = _bool(data.get("continuity_ok", True))
    direction_ok = _bool(data.get("direction_ok", True))
    checks: list[dict[str, Any]] = []
    if checklist is not None:
        answers = {}
        for item in data.get("checks") or []:
            if isinstance(item, dict):
                try:
                    answers[int(item.get("n"))] = item
                except (TypeError, ValueError):
                    continue
        for n, check in enumerate(checklist, 1):
            answer = answers.get(n, {})
            ok, seen = _bool(answer.get("ok")), _clean(answer.get("seen"))[:300]
            checks.append({**check, "ok": ok, "seen": seen})
            if ok:
                continue
            if check["group"] in ("continuity", "previous", "props"):
                continuity_ok = False
            else:
                framing_ok = False
            issues.append(f"{check['item']} — model thấy: {seen or 'không trả lời'}.")
    size_seen = str(data.get("shot_size_seen") or "").strip().lower().replace(" ", "_").replace("-", "_")
    angle_seen = str(data.get("camera_angle_seen") or "").strip().lower().replace(" ", "_").replace("-", "_")
    if shot is not None and checklist is not None:
        want_size = str(shot.shot_size or "")
        if want_size in SHOT_SIZE_ORDER and size_seen in SHOT_SIZE_ORDER and abs(
            SHOT_SIZE_ORDER.index(want_size) - SHOT_SIZE_ORDER.index(size_seen)
        ) > _SIZE_TOLERANCE:
            framing_ok = False
            issues.append(f"Cỡ cảnh: kịch bản cần {_SIZE_WORDS[want_size]}, khung đang là {_SIZE_WORDS[size_seen]}.")
        want_angle = str(shot.camera_angle or "")
        if want_angle in CAMERA_ANGLES and angle_seen in CAMERA_ANGLES and want_angle != angle_seen:
            framing_ok = False
            issues.append(f"Góc máy: kịch bản cần {_ANGLE_WORDS[want_angle]}, khung đang là {_ANGLE_WORDS[angle_seen]}.")
    for c in characters:
        want_side, want_facing = (expected or {}).get(c["code"], (None, None))
        if not c["present"]:
            continue
        if want_side and want_side != "center" and c["screen_side"] in ("left", "right") and c["screen_side"] != want_side:
            direction_ok = False
            issues.append(f"{c['code']} đứng {_SIDE_WORDS[c['screen_side']]}; hướng màn hình cần {_SIDE_WORDS.get(want_side, want_side)}.")
        if want_facing and c["facing"] != "unknown" and c["facing"] != want_facing:
            direction_ok = False
            issues.append(f"{c['code']} {_FACING_WORDS.get(c['facing'], c['facing'])}; hướng màn hình cần {_FACING_WORDS.get(want_facing, want_facing)}.")
    all_good = all(c["present"] and c["matches_reference"] is not False for c in characters)
    for c in characters:
        if not c["present"]:
            issues.append(f"Không thấy {c['code']} trong khung.")
        elif c["matches_reference"] is False:
            issues.append(f"{c['code']} không giống ảnh tham chiếu.")
    # Without a checklist the model's own verdict must also say pass (version 1 checks).
    said_pass = checklist is not None or str(data.get("verdict") or "").strip().lower() == "pass"
    verdict = ("pass" if said_pass and all_good and framing_ok and continuity_ok and direction_ok
               and not major_reported else "review")
    return {
        "verdict": verdict,
        "characters": characters,
        "framing_ok": framing_ok,
        "continuity_ok": continuity_ok,
        "direction_ok": direction_ok,
        "checks": checks,
        "shot_size_seen": size_seen if size_seen in SHOT_SIZE_ORDER else None,
        "camera_angle_seen": angle_seen if angle_seen in CAMERA_ANGLES else None,
        "qc_version": QC_VERSION if checklist is not None else 1,
        # Small, unclear details the model noted: kept, not shown and not failing the frame.
        "minor_issues": list(dict.fromkeys(minor_issues)),
        "issues": list(dict.fromkeys(issues)),
    }


def apply_identity(verdict: dict[str, Any], identity: Mapping[str, Any]) -> dict[str, Any]:
    """The verdict with the identity group (spec 9.4): a critical or major fail, a critical
    ``uncertain`` (listed apart as "needs a look"), a missing cast member or an unexpected person
    sends the frame to review; a minor fail is a warning. An identity check that did not finish (an
    unreadable answer, the provider failing) is review too; the rest of the check is kept."""
    out = {**verdict, "identity": dict(identity)}
    if identity.get("error"):
        out["verdict"] = "review"
        out["issues"] = [*verdict.get("issues", []), f"Chưa kiểm tra xong nhận diện nhân vật: {identity['error']}"]
        return out
    out["warnings"] = list(identity.get("warnings") or [])
    out["needs_a_look"] = list(identity.get("needs_a_look") or [])
    if identity.get("review"):
        out["verdict"] = "review"
        out["issues"] = list(dict.fromkeys([*verdict.get("issues", []), *(identity.get("issues") or []),
                                            *(f"Cần xem lại: {x}." for x in out["needs_a_look"])]))
    return out
