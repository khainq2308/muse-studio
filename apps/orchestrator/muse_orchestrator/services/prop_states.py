"""Prop instances and outfits through a project's scenes and shots (spec 8.2–8.3, step 1B).

A prop *definition* is a Story Bible ``prop`` entry (``prop_teacup``) or a signature prop without one
(``char_conan_edogawa.glasses``); an *instance* is one physical object, ``<definition>#<n>``. Its
state is set by a shot's ``shot_state.props`` or a scene's ``entry_state.props`` and holds in later
shots until one changes it:

- within a scene an instance keeps its last state; at the end of a shot ``handed_to X`` becomes
  ``in_hand`` of X (the same instance: the holder changes, not the owner) and ``dropped`` becomes
  ``on_surface``;
- across scenes the scene's link decides: ``story_start`` (the first scene) places signature props
  at their owner's default anchor, ``continues_previous`` carries the end state over,
  ``new_sequence`` resets places but never existence: a destroyed instance stays destroyed;
- only an explicit replacement (``replaces`` a destroyed instance) brings a kind of prop back.

Outfits carry the same way through every link (D47): ``story_start`` takes the first scene's declared
outfits, else each character's active outfit; later scenes, ``new_sequence`` included, keep the outfit
known at the end of the previous one; only a declared change (a scene's ``entry_state.outfits``, a
shot's ``outfit_id``) changes it. No fallback to the active outfit later; unknown stays unknown.

Pure: the caller passes the scenes in order with their shots in order.
"""
from __future__ import annotations

import copy
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

from muse_orchestrator.services.shot_state import Placement, PropState, SceneEntryState, StateIssue

HELD_STATES = frozenset({"worn", "carried", "in_hand"})
STATIC_STATES = frozenset({"worn", "carried", "in_hand", "on_surface", "stored"})


def definition_of(instance_id: str) -> str:
    return instance_id.split("#", 1)[0]


def instance_number(instance_id: str) -> int:
    return int(instance_id.split("#", 1)[1])


def holder_of(state: PropState | None) -> str | None:
    """Who has the instance after the state: the holder while held; the target after a hand-off."""
    if state is None:
        return None
    if state.state in HELD_STATES:
        return state.holder
    if state.state == "handed_to":
        return state.target_character
    return None


@dataclass(frozen=True)
class SignatureDefault:
    """A character's approved signature prop: placed at its anchor where the story starts."""

    definition: str
    owner: str
    anchor: Placement


@dataclass
class ShotPropsInput:
    shot_id: str
    props: Mapping[str, PropState]
    # Prop definitions the shot plans to show (its ``prop_codes``).
    shows: Sequence[str] = ()
    # Declared outfit changes of the shot (``shot_state.characters[code].outfit_id``).
    outfits: Mapping[str, str] = field(default_factory=dict)


@dataclass
class SceneInput:
    scene_id: str
    entry: SceneEntryState | None
    shots: Sequence[ShotPropsInput]


@dataclass
class Instance:
    instance_id: str
    owner: str | None
    # None: the state (or place) is unknown.
    state: PropState | None
    destroyed: bool = False
    replaces: str | None = None


@dataclass
class ShotProps:
    # State of every known instance when the shot starts, the shot's own states, and after it.
    start: dict[str, PropState | None]
    own: dict[str, PropState]
    end: dict[str, PropState | None]
    owners: dict[str, str | None]
    # Character code -> (outfit id, source) when the shot starts, before its own change. Source:
    # ``active`` (story start default), ``scene_entry`` (this scene's entry state), ``carried``.
    outfits: dict[str, tuple[str, str]] = field(default_factory=dict)


@dataclass
class Timeline:
    shots: dict[str, ShotProps] = field(default_factory=dict)
    scene_links: dict[str, tuple[str, str]] = field(default_factory=dict)   # scene id -> (link, source)
    issues: dict[str, list[StateIssue]] = field(default_factory=dict)      # shot id -> lint
    scene_issues: dict[str, list[StateIssue]] = field(default_factory=dict)
    # Scene id -> each character's outfit id when the scene starts.
    scene_outfits: dict[str, dict[str, str]] = field(default_factory=dict)
    # Write-time rejections (an invalid replacement, story_start on a later scene).
    errors: list[str] = field(default_factory=list)


def _at_anchor(owner: str, anchor: Placement) -> PropState:
    return PropState(state="worn", holder=owner, placement=anchor)


def _after_shot(state: PropState | None) -> PropState | None:
    """The state an event leaves at the end of the shot (spec 8.3)."""
    if state is None:
        return None
    if state.state == "handed_to":
        return PropState(
            state="in_hand", holder=state.target_character, placement=Placement(body_part="hand", side="unknown")
        )
    if state.state == "dropped":
        return PropState(state="on_surface", surface=state.surface)
    return state


def _place_unknown(state: PropState | None) -> bool:
    if state is None:
        return True
    return state.state in ("on_surface", "dropped") and (state.surface or "").strip().lower() == "unknown"


class _Builder:
    def __init__(self, signatures: Sequence[SignatureDefault], active_outfits: Mapping[str, str]) -> None:
        self.active_outfits = dict(active_outfits)
        # Character code -> (outfit id, kind, where): kind ``active``, ``scene_entry`` or ``shot_state``.
        self.outfits: dict[str, tuple[str, str, str]] = {}
        self.scene_id = ""
        self.signatures = list(signatures)
        self.signature_owner = {s.definition: s.owner for s in self.signatures}
        self.known: dict[str, Instance] = {}
        self.timeline = Timeline()

    def _issue(self, bucket: dict[str, list[StateIssue]], key: str, issue: StateIssue) -> None:
        bucket.setdefault(key, [])
        if issue not in bucket[key]:
            bucket[key].append(issue)

    def current(self, definition: str, owner: str | None = None) -> Instance | None:
        """The newest instance of a definition that is not destroyed (optionally of one owner)."""
        alive = [
            i for i in self.known.values()
            if definition_of(i.instance_id) == definition and not i.destroyed
            and (owner is None or i.owner == owner)
        ]
        return max(alive, key=lambda i: instance_number(i.instance_id)) if alive else None

    def apply(self, instance_id: str, state: PropState, report: tuple[dict[str, list[StateIssue]], str], field_name: str) -> bool:
        """Apply one state; False when it is refused (a destroyed instance used again)."""
        bucket, key = report
        inst = self.known.get(instance_id)
        if inst is not None and inst.destroyed:
            self._issue(bucket, key, StateIssue(
                "PROP_DESTROYED", "blocker",
                f"'{instance_id}' đã bị phá hủy ở cảnh trước; hãy dùng một bản mới của đạo cụ thay vì dùng lại.",
                field_name,
            ))
            return False
        owner = state.owner
        if state.replaces is not None:
            old = self.known.get(state.replaces)
            if old is None or not old.destroyed:
                self.timeline.errors.append(
                    f"'{instance_id}' replaces '{state.replaces}', which is not a destroyed instance"
                )
            elif owner is None:
                owner = old.owner
        if inst is None:
            if owner is None:
                owner = self.signature_owner.get(definition_of(instance_id))
            inst = Instance(instance_id, owner, None, replaces=state.replaces)
            self.known[instance_id] = inst
        elif state.owner is not None and state.owner != inst.owner:
            held = f"belongs to '{inst.owner}'" if inst.owner is not None else "was created without an owner"
            self.timeline.errors.append(f"'{instance_id}' {held}; an owner is set once, when the instance is created")
        inst.state = state
        inst.destroyed = state.state == "destroyed"
        return True

    def snapshot(self) -> dict[str, PropState | None]:
        return {iid: copy.copy(i.state) for iid, i in self.known.items()}

    def start_outfits(self, index: int, scene: SceneInput) -> None:
        self.scene_id = scene.scene_id
        if index == 0:
            self.outfits = {code: (oid, "active", scene.scene_id) for code, oid in self.active_outfits.items() if oid}
        if scene.entry is not None:
            for code, oid in scene.entry.outfits.items():
                self.outfits[code] = (oid, "scene_entry", scene.scene_id)
        self.timeline.scene_outfits[scene.scene_id] = {code: oid for code, (oid, _k, _w) in self.outfits.items()}

    def outfit_view(self) -> dict[str, tuple[str, str]]:
        def source(kind: str, where: str) -> str:
            if kind == "active":
                return "active"
            return "scene_entry" if kind == "scene_entry" and where == self.scene_id else "carried"
        return {code: (oid, source(kind, where)) for code, (oid, kind, where) in self.outfits.items()}

    def start_scene(self, index: int, scene: SceneInput, first_shot: str | None) -> None:
        self.start_outfits(index, scene)
        entry = scene.entry
        if index == 0:
            link, source = "story_start", (entry.source if entry is not None else "default")
            if entry is not None and entry.link != "story_start":
                self.timeline.errors.append("the first scene of a project starts the story: its link is story_start")
        elif entry is None:
            link, source = "continues_previous", "default"
        else:
            link, source = entry.link, entry.source
            if link == "story_start":
                self.timeline.errors.append("only the first scene of a project has the link story_start")
        self.timeline.scene_links[scene.scene_id] = (link, source)
        report = (self.timeline.scene_issues, scene.scene_id)
        entry_props = dict(entry.props) if entry is not None else {}
        listed = {definition_of(i) for i in entry_props}

        if link == "new_sequence":
            held_by_owner = {
                iid: (not i.destroyed and i.state is not None and holder_of(i.state) == i.owner
                      and i.state.state in HELD_STATES)
                for iid, i in self.known.items()
            }
            for inst in self.known.values():
                if not inst.destroyed:
                    inst.state = None
        for instance_id, state in entry_props.items():
            self.apply(instance_id, state, report, "entry_state.props")

        for sig in self.signatures:
            if sig.definition in listed:
                continue
            if link == "story_start" and self.current(sig.definition, sig.owner) is None:
                iid = f"{sig.definition}#1"
                if iid not in self.known:
                    self.known[iid] = Instance(iid, sig.owner, _at_anchor(sig.owner, sig.anchor))
            elif link == "new_sequence":
                inst = self.current(sig.definition, sig.owner)
                if inst is not None and held_by_owner.get(inst.instance_id):
                    inst.state = _at_anchor(sig.owner, sig.anchor)

        if link == "continues_previous" and source == "default" and index > 0:
            crossing = [
                iid for iid, i in self.known.items()
                if not i.destroyed and i.state is not None and not self._at_default(i)
            ]
            if crossing:
                self._issue(report[0], report[1], StateIssue(
                    "PROP_STATE_ACROSS_SCENE_UNCONFIRMED", "warning",
                    f"Trạng thái đạo cụ được mang sang cảnh này theo mặc định, chưa xác nhận: {', '.join(sorted(crossing))}.",
                    "entry_state",
                ))
        if first_shot is not None:
            for issue in self.timeline.scene_issues.get(scene.scene_id, []):
                self._issue(self.timeline.issues, first_shot, issue)

    def _at_default(self, inst: Instance) -> bool:
        sig = next((s for s in self.signatures if s.definition == definition_of(inst.instance_id)
                    and s.owner == inst.owner), None)
        return sig is not None and inst.state == _at_anchor(sig.owner, sig.anchor)

    def run_shot(self, shot: ShotPropsInput) -> None:
        outfits = self.outfit_view()
        for code, oid in shot.outfits.items():
            self.outfits[code] = (oid, "shot_state", shot.shot_id)
        start = self.snapshot()
        owners_before = {iid: i.owner for iid, i in self.known.items()}
        report = (self.timeline.issues, shot.shot_id)
        # A refused state (a destroyed instance) never reaches the shot's prompts.
        own = {iid: state for iid, state in shot.props.items() if self.apply(iid, state, report, "shot_state.props")}
        for definition in shot.shows:
            inst = self.current(definition)
            if inst is None or inst.instance_id in shot.props:
                continue
            if _place_unknown(inst.state):
                self._issue(self.timeline.issues, shot.shot_id, StateIssue(
                    "PROP_LOCATION_UNKNOWN", "warning",
                    f"Shot định cho thấy '{inst.instance_id}' nhưng chưa biết nó đang ở đâu; hãy ghi vị trí của nó trong trạng thái đạo cụ của shot.",
                    "shot_state.props",
                ))
        for inst in self.known.values():
            inst.state = _after_shot(inst.state)
        self.timeline.shots[shot.shot_id] = ShotProps(
            start=start, own=own, end=self.snapshot(),
            owners={**owners_before, **{iid: i.owner for iid, i in self.known.items()}},
            outfits=outfits,
        )


def build_timeline(
    scenes: Sequence[SceneInput], signatures: Sequence[SignatureDefault] = (),
    active_outfits: Mapping[str, str] | None = None,
) -> Timeline:
    """``active_outfits``: each version-2 character's active outfit id, the story-start default."""
    builder = _Builder(signatures, active_outfits or {})
    for index, scene in enumerate(scenes):
        builder.start_scene(index, scene, scene.shots[0].shot_id if scene.shots else None)
        for shot in scene.shots:
            builder.run_shot(shot)
    return builder.timeline


def shot_prop_states(props: ShotProps, *, opening: bool) -> dict[str, PropState]:
    """Instances with a known state for a prompt.

    ``opening`` (the first frame) takes the state when the shot starts, unless the shot itself sets
    a static state (the prop is shown in that state); an event in the shot (a hand-off, a drop)
    happens after the first frame. Otherwise the shot's own state wins over the start state.
    """
    result: dict[str, PropState] = {}
    for instance_id in {*props.start, *props.own}:
        own = props.own.get(instance_id)
        start = props.start.get(instance_id)
        if opening:
            state = own if own is not None and own.state in STATIC_STATES else start
        else:
            state = own if own is not None else start
        if state is not None and state.state != "destroyed":
            result[instance_id] = state
    return result


def prop_state_text(state: PropState, names: Mapping[str, str]) -> str:
    """A state in prompt words, with the character's own side ('' when the place is unknown)."""
    who = names.get(state.holder or "", state.holder or "")
    placement = state.placement
    side = placement.side if placement is not None and placement.side in ("left", "right") else ""
    part = placement.body_part if placement is not None else ""
    if state.state == "worn":
        where = f"{side} {part}".strip() if part not in ("none", "") else ""
        return f"worn by {who}" + (f" on the {where} ({who}'s own {side})" if side else f" on the {where}" if where else "")
    if state.state == "carried":
        return f"carried by {who}" + (f" in the {part}" if part == "pocket" else f" on the {part}" if part else "")
    if state.state == "in_hand":
        return f"held in {who}'s {side} hand ({who}'s own {side})" if side else f"held in {who}'s hand"
    if state.state in ("on_surface", "dropped"):
        surface = (state.surface or "").strip()
        if surface.lower() == "unknown":
            return ""
        return f"on {surface}" if state.state == "on_surface" else f"{who + ' drops it' if who else 'it falls'} onto {surface}"
    if state.state == "handed_to":
        target = names.get(state.target_character or "", state.target_character or "")
        return f"{who} hands it to {target}"
    if state.state == "stored":
        return f"put away in {state.container}"
    return ""


__all__ = [
    "SceneInput", "ShotPropsInput", "ShotProps", "SignatureDefault", "Timeline", "build_timeline",
    "definition_of", "holder_of", "prop_state_text", "shot_prop_states",
]
