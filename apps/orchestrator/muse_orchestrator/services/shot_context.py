"""One shot's effective state for its prompts and checks (step 1B), shared by the three callers.

The prompt compiler (full shot and image-to-video), the first-frame prompt and the first-frame
check all need the same derived facts, so they are built here once: the effective shot state
(``services/shot_state.py``), the screen direction with the shot state applied, each character's
view sentence, the prop states of the shot (``services/prop_states.py``) and the lint of both. A
shot with no shot state, in a project with no entry states and no ready version-2 characters, gets
nothing new: its prompts stay byte-identical.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from muse_orchestrator.services.character_dna import CharacterDnaV2, approved_values, is_v2
from muse_orchestrator.services.character_prompt import (
    PromptBudget,
    first_frame_block,
    full_shot_block,
    per_character,
    profile_for_prompts,
    video_locks,
)
from muse_orchestrator.services.character_references import reference_mode, stored_profile
from muse_orchestrator.services.reference_selection import (
    CLOSE_SIZES,
    CastMember,
    Selection,
    importance,
    select_check,
    select_still,
    select_video,
)
from muse_orchestrator.services.screen_direction import _names
from muse_orchestrator.services.prop_states import (
    SceneInput,
    ShotProps,
    ShotPropsInput,
    SignatureDefault,
    Timeline,
    build_timeline,
    definition_of,
    holder_of,
    prop_state_text,
    shot_prop_states,
)
from muse_orchestrator.services.shot_state import (
    EffectiveShotState,
    Placement,
    ShotState,
    StateIssue,
    direction_part,
    effective_state,
    lint_shot_state,
    merged_direction,
    stored_entry_state,
    stored_shot_state,
    view_sentence,
)


@dataclass
class ShotContext:
    stored: ShotState
    effective: EffectiveShotState
    direction: str
    views: dict[str, str]
    # Prop instance -> state text, for the opening frame and for the whole shot.
    opening_props: dict[str, str]
    shot_props: dict[str, str]
    # Character code -> state texts of the instances they hold (opening frame, whole shot).
    opening_held: dict[str, list[str]] = field(default_factory=dict)
    shot_held: dict[str, list[str]] = field(default_factory=dict)
    # Character code -> prop definitions they hold (opening frame, whole shot).
    opening_held_props: dict[str, set[str]] = field(default_factory=dict)
    shot_held_props: dict[str, set[str]] = field(default_factory=dict)
    issues: list[StateIssue] = field(default_factory=list)
    props: ShotProps | None = None


def _profile(entry: Any) -> CharacterDnaV2 | None:
    attrs = entry.mutable_attributes if isinstance(entry.mutable_attributes, Mapping) else {}
    if not is_v2(attrs):
        return None
    try:
        return CharacterDnaV2.model_validate(attrs.get("dna"))
    except ValueError:
        return None


def ready_profiles(entries: Sequence[Any]) -> dict[str, CharacterDnaV2]:
    """Version-2 profiles that may drive prompts (approved and ready), by character code."""
    result: dict[str, CharacterDnaV2] = {}
    for entry in entries:
        if entry.entry_type != "character":
            continue
        profile = profile_for_prompts(entry.mutable_attributes if isinstance(entry.mutable_attributes, Mapping) else None)
        if profile is not None:
            result[entry.code_name] = profile
    return result


def outfit_and_expression_ids(entries: Sequence[Any]) -> tuple[dict[str, list[str] | None], dict[str, list[str] | None]]:
    """Each character's outfit ids and expression ids; None for a version-1 character."""
    outfits: dict[str, list[str] | None] = {}
    expressions: dict[str, list[str] | None] = {}
    for entry in entries:
        if entry.entry_type != "character":
            continue
        profile = _profile(entry)
        outfits[entry.code_name] = [o.id for o in profile.outfits] if profile else None
        expressions[entry.code_name] = list(profile.performance.expressions) if profile else None
    return outfits, expressions


def signature_defaults(profiles: Mapping[str, CharacterDnaV2]) -> list[SignatureDefault]:
    """Approved signature props of ready characters, placed at their anchor where the story starts."""
    defaults: list[SignatureDefault] = []
    for code, profile in profiles.items():
        approved = approved_values(profile)
        for prop in profile.signature_props:
            if f"signature_props.{prop.id}" not in approved:
                continue
            if prop.ownership == "outfit" and profile.active_outfit_id not in (prop.outfit_ids or []):
                continue
            definition = prop.prop_code or f"{code}.{prop.id}"
            anchor = Placement(body_part=prop.default_anchor.body_part, side=prop.default_anchor.side)
            defaults.append(SignatureDefault(definition, code, anchor))
    return defaults


def active_outfit_ids(entries: Sequence[Any]) -> dict[str, str]:
    """Each version-2 character's active outfit id: where its outfit starts (D47)."""
    result: dict[str, str] = {}
    for entry in entries:
        profile = _profile(entry) if entry.entry_type == "character" else None
        if profile is not None:
            result[entry.code_name] = profile.active_outfit_id
    return result


def project_timeline(
    scenes: Sequence[Any], shots: Sequence[Any], entries: Sequence[Any],
    overrides: Mapping[str, Mapping[str, Any]] | None = None,
    scene_overrides: Mapping[str, Mapping[str, Any] | None] | None = None,
) -> Timeline:
    """Prop and outfit timeline of a project. ``overrides`` replace a shot's fields (``shot_state``,
    ``prop_codes``) and ``scene_overrides`` a scene's ``entry_state``, for a would-be write."""
    overrides = overrides or {}
    scene_overrides = scene_overrides or {}
    by_scene: dict[str, list[Any]] = {}
    for shot in shots:
        by_scene.setdefault(shot.scene_id, []).append(shot)
    inputs: list[SceneInput] = []
    for scene in scenes:
        entry_data = scene_overrides[scene.id] if scene.id in scene_overrides else scene.entry_state
        shot_inputs = []
        for shot in sorted(by_scene.get(scene.id, []), key=lambda s: s.sequence_index):
            values = overrides.get(shot.id, {})
            stored = stored_shot_state(values.get("shot_state", shot.shot_state))
            shot_inputs.append(ShotPropsInput(
                shot.id, dict(stored.props), list(values.get("prop_codes", shot.prop_codes) or []),
                {code: c.outfit_id for code, c in stored.characters.items() if c.outfit_id is not None},
            ))
        inputs.append(SceneInput(scene.id, stored_entry_state(entry_data), shot_inputs))
    return build_timeline(inputs, signature_defaults(ready_profiles(entries)), active_outfit_ids(entries))


def _relevant(states: Mapping[str, Any], props: ShotProps, cast: Sequence[str], shows: Sequence[str]) -> list[str]:
    """Instances a prompt names: shown by the shot, set by it, or held by a cast member."""
    return sorted(
        iid for iid, state in states.items()
        if definition_of(iid) in shows or iid in props.own or holder_of(state) in cast
        or getattr(state, "holder", None) in cast
    )


def build_context(
    *,
    shot: Any,
    values: Mapping[str, Any],
    direction: str,
    names: Mapping[str, str],
    entries: Mapping[str, Any],
    timeline: Timeline | None,
    profiles: Mapping[str, CharacterDnaV2],
) -> ShotContext:
    """``values`` are the shot's (possibly overridden) fields; ``direction`` its carried screen
    direction for the cast; ``names`` every character's display name by code."""
    stored = stored_shot_state(values.get("shot_state", getattr(shot, "shot_state", None)))
    cast = [c for c in values.get("subject_codes") or [] if c in names]
    props = timeline.shots.get(shot.id) if timeline is not None else None
    prop_words = [
        str(getattr(entries.get(code), "display_name", "") or code.removeprefix("prop_").replace("_", " "))
        for code in values.get("prop_codes") or []
    ]
    effective = effective_state(
        stored, cast=cast, names=names, shot_size=values.get("shot_size") or "",
        composition=values.get("composition") or "", action=values.get("action") or "",
        action_start=values.get("action_start") or "", direction=direction,
        outfit_overrides=values.get("outfit_overrides") or {},
        outfits=props.outfits if props is not None else {},
        has_dialogue=bool(values.get("dialogue_lines")),
        prop_words=prop_words,
    )
    views = {
        code: sentence for code, c in effective.characters.items()
        if (sentence := view_sentence(c.camera_view, c.head_turn))
    }
    issues = lint_shot_state(
        stored, effective, camera_angle=values.get("camera_angle") or "",
        shot_size=values.get("shot_size") or "", composition=values.get("composition") or "",
        action=values.get("action") or "", outfit_overrides=values.get("outfit_overrides") or {}, names=names,
    )
    opening: dict[str, str] = {}
    whole: dict[str, str] = {}
    held: tuple[dict[str, list[str]], dict[str, list[str]]] = ({}, {})
    held_props: tuple[dict[str, set[str]], dict[str, set[str]]] = ({}, {})
    if props is not None:
        issues.extend(timeline.issues.get(shot.id, []) if timeline is not None else [])
        shows = list(values.get("prop_codes") or [])
        for target, by_holder, props_by_holder, opening_flag in (
            (opening, held[0], held_props[0], True), (whole, held[1], held_props[1], False)
        ):
            states = shot_prop_states(props, opening=opening_flag)
            for iid in _relevant(states, props, cast, shows):
                text = prop_state_text(states[iid], names)
                if not text:
                    continue
                target[iid] = text
                holder = holder_of(states[iid]) or states[iid].holder
                if holder in cast:
                    by_holder.setdefault(holder, []).append(text)
                    props_by_holder.setdefault(holder, set()).add(definition_of(iid))
    return ShotContext(
        stored=stored, effective=effective,
        direction=merged_direction(direction, stored, effective, names),
        views=views, opening_props=opening, shot_props=whole, opening_held=held[0], shot_held=held[1],
        opening_held_props=held_props[0], shot_held_props=held_props[1],
        issues=issues, props=props,
    )


def prop_lines(states: Mapping[str, str]) -> dict[str, str]:
    """``{definition id: "state; state"}``: one line per prop definition, instances in order."""
    counts: dict[str, int] = {}
    for iid in states:
        counts[definition_of(iid)] = counts.get(definition_of(iid), 0) + 1
    grouped: dict[str, list[str]] = {}
    for iid, text in states.items():
        definition = definition_of(iid)
        label = f"#{iid.split('#')[1]} " if counts[definition] > 1 else ""
        grouped.setdefault(definition, []).append(f"{label}{text}")
    return {d: "; ".join(texts) for d, texts in grouped.items()}


def dna_blocks(
    context: ShotContext, profiles: Mapping[str, CharacterDnaV2], names: Mapping[str, str], budget: PromptBudget,
    *, kind: Literal["first_frame", "full_shot"],
) -> dict[str, str]:
    """Character blocks from ready version-2 profiles (none in step 1B: readiness needs step 1C)."""
    cast = list(context.effective.characters)
    words = per_character(budget, len(cast))
    blocks: dict[str, str] = {}
    for code, character in context.effective.characters.items():
        profile = profiles.get(code)
        if profile is None:
            continue
        build = first_frame_block if kind == "first_frame" else full_shot_block
        held = context.opening_held if kind == "first_frame" else context.shot_held
        blocks[code] = build(names.get(code, code), profile, character, cast=cast, props=held.get(code, []), words=words).text
    return blocks


def identity_locks(
    context: ShotContext, profiles: Mapping[str, CharacterDnaV2], names: Mapping[str, str], budget: PromptBudget,
    continuity_state: str,
) -> list[str]:
    """Image-to-video locks of the ready characters, when the ``video_identity_locks`` setting is on."""
    cast = list(context.effective.characters)
    words = per_character(budget, len(cast))
    locks: list[str] = []
    for code, character in context.effective.characters.items():
        profile = profiles.get(code)
        if profile is None:
            continue
        approved = approved_values(profile)
        signature = [
            f"{p.description} on the {p.default_anchor.side} {p.default_anchor.body_part}".replace(" none ", " ")
            if p.default_anchor.side in ("left", "right") else p.description
            for p in profile.signature_props if f"signature_props.{p.id}" in approved and p.description
        ]
        facts = direction_part(continuity_state, code, names.get(code, code)) or ""
        block = video_locks(names.get(code, code), profile, character, held_props=context.opening_held.get(code, []),
                            signature_props=signature, facts=facts, words=words)
        if block.text:
            locks.append(block.text)
    return locks


_SHOT_FIELDS = (
    "subject_codes", "shot_size", "camera_angle", "composition", "action", "action_start",
    "outfit_overrides", "dialogue_lines", "prop_codes", "shot_state",
)


async def load_shot_context(
    repository: Any, shot: Any, entries: Mapping[str, Any], direction: str
) -> tuple[ShotContext, dict[str, CharacterDnaV2], dict[str, str]]:
    """``(context, ready profiles, character names)`` of one stored shot, for the first-frame
    prompt and check; ``direction`` is its carried screen direction for the cast."""
    shots = await repository.list_project_shots(shot.project_id) or []
    scenes = await repository.list_project_scenes(shot.project_id)
    profiles = ready_profiles(list(entries.values()))
    names = {code: e.display_name for code, e in entries.items() if e.entry_type == "character"}
    context = build_context(
        shot=shot, values=shot_values(shot), direction=direction,
        names=names, entries=entries,
        timeline=project_timeline(scenes, shots, list(entries.values())), profiles=profiles,
    )
    return context, profiles, names


# --- reference selection inputs (spec 6.3–6.6, step 1C) ---------------------------------------------

def _identity(entry: Any, character: Any, regions: Sequence[str], shot_size: str) -> tuple[str | None, str]:
    """The image of a character's identity slot: in typed mode the face sheet when the face is the main
    planned region (a close size), else the turnaround of the outfit worn (with the view unknown, the
    turnaround, which shows every angle); in legacy mode the entry's first image, as before."""
    attrs = entry.mutable_attributes if isinstance(entry.mutable_attributes, Mapping) else None
    profile = stored_profile(attrs)
    if profile is None or reference_mode(profile) != "typed":
        first = next((r for r in entry.reference_asset_ids or [] if r), None)
        return first, "legacy"
    approved = [r for r in profile.references if r.status == "approved"]
    face = next((r for r in approved if r.kind == "face_sheet"), None)
    outfit = getattr(character, "outfit_id", None) or profile.active_outfit_id
    turnaround = next((r for r in approved if r.kind == "turnaround" and r.outfit_id == outfit), None)
    canonical = next((r for r in approved if r.kind == "canonical"), None)
    face_main = "face" in regions and shot_size in CLOSE_SIZES
    view_known = character is not None and character.camera_view.angle != "unknown"
    if face is not None and face_main and view_known:
        return face.asset_id, "face_sheet"
    if turnaround is not None:
        return turnaround.asset_id, "turnaround"
    if face is not None and face_main:
        return face.asset_id, "face_sheet"
    if canonical is not None:
        return canonical.asset_id, "canonical"
    return (face.asset_id, "face_sheet") if face is not None else (None, "none")


_COMMON_WORDS = frozenset({"ran", "will", "may", "rose", "mark", "bill", "grace", "hope", "joy", "sky", "sun",
                           "ray", "art", "jack", "kit", "pat", "bob", "sue", "dawn", "summer"})


def selection_cast(
    context: ShotContext, entries: Mapping[str, Any], values: Mapping[str, Any], *, opening: bool
) -> list[CastMember]:
    """The cast as the reference selection sees it: importance (6.3) and identity image.

    ``opening`` uses the opening regions (the first frame), else the planned clip regions (video)."""
    cast = [c for c in values.get("subject_codes") or [] if c in entries]
    # A first name that is also a common English word ("Ran" in "Yuka ran down") is not a mention.
    words = {c: sorted(_names(c, getattr(entries[c], "display_name", c)) - _COMMON_WORDS) for c in cast}
    speakers = [str(line.get("speaker")) for line in values.get("dialogue_lines") or [] if isinstance(line, Mapping)]
    held = context.opening_held_props if opening else context.shot_held_props
    key_props = set(values.get("prop_codes") or [])
    pov = context.effective.pov.character if context.effective.pov is not None else None
    shot_size = values.get("shot_size") or ""
    members: list[CastMember] = []
    for code in cast:
        character = context.effective.characters.get(code)
        regions = (character.opening_regions if opening else character.clip_regions) if character else []
        score, acts = importance(
            code, words[code], cast=cast, cast_words=words, action=values.get("action_start" if opening else "action") or values.get("action") or "",
            composition=values.get("composition") or "", speakers=speakers, face_planned="face" in regions,
            shot_size=shot_size, holds_key_prop=bool(held.get(code, set()) & key_props),
        )
        identity, kind = _identity(entries[code], character, regions, shot_size)
        # The point-of-view character is the camera: no identity slot (8.1.1).
        members.append(CastMember(code, score, identity, kind, speaks=code in speakers, acts=acts, in_frame=code != pov))
    return members


def entry_first_reference(entries: Mapping[str, Any], code: str | None) -> str | None:
    entry = entries.get(code or "")
    return next((r for r in getattr(entry, "reference_asset_ids", None) or [] if r), None) if entry is not None else None


def shot_values(shot: Any) -> dict[str, Any]:
    return {name: getattr(shot, name, None) for name in _SHOT_FIELDS}


def still_selection(context: ShotContext, shot: Any, entries: Mapping[str, Any], style_id: str | None,
                    master: str | None) -> Selection:
    """The images of a first frame (6.4, still image)."""
    values = shot_values(shot)
    return select_still(
        intent=context.effective.intent, style=style_id, operator=list(shot.reference_asset_ids or []),
        tags=context.effective.reference_tags, cast=selection_cast(context, entries, values, opening=True),
        master=master, location=entry_first_reference(entries, shot.location_code),
        prop_sheets=[r for r in (entry_first_reference(entries, p) for p in shot.prop_codes or []) if r],
    )


def video_selection(context: ShotContext, shot: Any, entries: Mapping[str, Any], first_frame: str | None) -> Selection:
    """The images of a video next to its first frame (6.4, video)."""
    values = shot_values(shot)
    return select_video(
        intent=context.effective.intent, first_frame=first_frame, operator=list(shot.reference_asset_ids or []),
        tags=context.effective.reference_tags, cast=selection_cast(context, entries, values, opening=False),
        prop_sheets=[r for r in (entry_first_reference(entries, p) for p in shot.prop_codes or []) if r],
    )


def check_selection(context: ShotContext, shot: Any, entries: Mapping[str, Any], master: str | None,
                    set_checked: bool) -> Selection:
    """The images of a first-frame check (6.4, checks)."""
    return select_check(
        cast=selection_cast(context, entries, shot_values(shot), opening=True), master=master,
        location=entry_first_reference(entries, shot.location_code), set_checked=set_checked,
    )
