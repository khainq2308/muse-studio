"""Shot state: what a shot is for and how each character is seen in it (step 1B).

docs/CHARACTER_DNA_SPEC.md sections 2.1, 8.1, 8.4 and 14.4 are the specification. A shot's
``shot_state`` (JSON, migration 0017) holds only what the operator set; everything else is derived
here at compile time and never stored:

- the legacy adapter maps the scene-carried ``screen_direction`` text to screen position, eyeline
  and movement, only where the text's meaning is proven (14.4); body view and head turn are never
  inferred from it;
- planned regions come from the shot size plus the regions the action names (8.4);
- the face view comes from the body view and the head turn (8.4 table);
- the intent defaults from size, cast, movement and dialogue (6.4).

Everything here is pure: no database. Prop states across shots and scenes are in
``services/prop_states.py``.
"""
from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from muse_orchestrator.services.character_dna import BODY_PARTS
from muse_orchestrator.services.continuity_state import parse_state
from muse_orchestrator.services.screen_direction import _names, subject_key_for

REGIONS = (
    "face", "face_eyes", "face_mouth", "hair_front", "hair_side", "hair_back", "upper_body",
    "lower_body", "left_wrist", "right_wrist", "left_hand", "right_hand", "feet", "full_body",
)
FACE_REGIONS = frozenset({"face", "face_eyes", "face_mouth"})
INTENTS = ("environment_establishing", "character_group", "action_wide", "dialogue", "close_up", "prop_insert")
PROP_STATES = ("worn", "carried", "in_hand", "on_surface", "handed_to", "stored", "dropped", "destroyed")

Region = Literal[
    "face", "face_eyes", "face_mouth", "hair_front", "hair_side", "hair_back", "upper_body",
    "lower_body", "left_wrist", "right_wrist", "left_hand", "right_hand", "feet", "full_body",
]
BodyView = Literal["front", "three_quarter", "profile", "back", "unknown"]
VisibleSide = Literal["character_left", "character_right", "none"]
HeadTurn = Literal[
    "forward", "toward_character_left", "toward_character_right", "over_shoulder_left",
    "over_shoulder_right", "unknown",
]
ScreenPosition = Literal["screen_left", "center", "screen_right", "unknown"]
EyelineDirection = Literal["screen_left", "screen_right", "camera", "up", "down", "unknown"]
MovementDirection = Literal["screen_left", "screen_right", "toward_camera", "away_from_camera", "stationary", "unknown"]
Intent = Literal["environment_establishing", "character_group", "action_wide", "dialogue", "close_up", "prop_insert"]
PropStateName = Literal["worn", "carried", "in_hand", "on_surface", "handed_to", "stored", "dropped", "destroyed"]
SceneLink = Literal["story_start", "continues_previous", "new_sequence"]

Code = Annotated[str, Field(min_length=1, max_length=128)]
ShortText = Annotated[str, Field(min_length=1, max_length=200)]
# ``<definition id>#<n>``: a Story Bible prop code, or ``<character code>.<signature id>`` (spec 8.3).
INSTANCE_PATTERN = r"^[a-z0-9_]+(?:\.[a-z0-9_]+)?#[1-9][0-9]{0,3}$"
InstanceId = Annotated[str, Field(pattern=INSTANCE_PATTERN, max_length=200)]
# Role tag of an operator shot reference (spec 6.4): untagged images count as ``pose``.
ReferenceTag = Annotated[str, Field(pattern=r"^(?:pose|layout|character:[A-Za-z0-9_]{1,128}|prop:[a-z0-9_.#]{1,200})$")]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CameraView(_Strict):
    angle: BodyView = "unknown"
    # Three-quarter and profile name the side of the character's body that faces the camera.
    visible_side: VisibleSide | None = None

    @model_validator(mode="after")
    def _side_fits_angle(self) -> "CameraView":
        sided = self.angle in ("three_quarter", "profile")
        if sided and self.visible_side not in ("character_left", "character_right"):
            raise ValueError(f"camera_view '{self.angle}' needs visible_side character_left or character_right")
        if not sided and self.visible_side not in (None, "none"):
            raise ValueError(f"camera_view '{self.angle}' has no visible side")
        return self


class Eyeline(_Strict):
    direction: EyelineDirection = "unknown"
    # A character code, a prop instance id or a set element (text).
    target: Annotated[str, Field(max_length=200)] | None = None


class CharacterShotState(_Strict):
    outfit_id: Annotated[str, Field(pattern=r"^[a-z0-9_]+$", max_length=64)] | None = None
    expression: Annotated[str, Field(pattern=r"^[a-z0-9_]+$", max_length=64)] | None = None
    camera_view: CameraView | None = None
    head_turn: HeadTurn | None = None
    screen_position: ScreenPosition | None = None
    eyeline: Eyeline | None = None
    movement_direction: MovementDirection | None = None
    # Optional override of the planned regions (derived from size and action otherwise).
    clip_regions: list[Region] | None = Field(default=None, max_length=len(REGIONS))


class Placement(_Strict):
    body_part: Literal["face", "head", "neck", "chest", "wrist", "hand", "waist", "back", "pocket", "none"]
    # The character's own sides; ``unknown`` while a hand-off has not said which hand.
    side: Literal["left", "right", "center", "none", "unknown"]


class PropState(_Strict):
    state: PropStateName
    holder: Code | None = None
    placement: Placement | None = None
    surface: ShortText | None = None
    target_character: Code | None = None
    container: ShortText | None = None
    # Set when the instance is created; inherited by a replacement unless stated.
    owner: Code | None = None
    replaces: InstanceId | None = None

    @model_validator(mode="after")
    def _required_fields(self) -> "PropState":
        s = self.state
        need: dict[str, tuple[str, ...]] = {
            "worn": ("holder", "placement"), "carried": ("holder", "placement"),
            "in_hand": ("holder", "placement"), "on_surface": ("surface",),
            "handed_to": ("holder", "target_character"), "stored": ("container",), "dropped": ("surface",),
        }
        missing = [name for name in need.get(s, ()) if getattr(self, name) is None]
        if missing:
            raise ValueError(f"prop state '{s}' needs {', '.join(missing)}")
        if s == "carried" and self.placement and self.placement.body_part not in ("pocket", "back", "waist"):
            raise ValueError("a carried prop is in a pocket, on the back or at the waist")
        if s == "in_hand" and self.placement and (
            self.placement.body_part != "hand" or self.placement.side not in ("left", "right", "unknown")
        ):
            raise ValueError("an in_hand prop has placement.body_part 'hand' and side left, right or unknown")
        return self


class IntentValue(_Strict):
    value: Intent
    source: Literal["operator"] = "operator"


class PovSource(_Strict):
    character: Code | None = None
    kind: Literal["unnamed"] | None = None
    # The POV character's own regions that the frame shows (their hands holding a prop).
    visible_regions: list[Region] = Field(default_factory=list, max_length=len(REGIONS))
    source: Literal["operator"] = "operator"

    @model_validator(mode="after")
    def _named_or_unnamed(self) -> "PovSource":
        if (self.character is None) == (self.kind is None):
            raise ValueError("pov names a character, or has kind 'unnamed' and no character")
        return self


class ShotState(_Strict):
    intent: IntentValue | None = None
    pov: PovSource | None = None
    characters: dict[Code, CharacterShotState] = Field(default_factory=dict, max_length=32)
    # Keyed by prop instance (spec 8.3): the state of the instance in this shot.
    props: dict[InstanceId, PropState] = Field(default_factory=dict, max_length=32)
    # Role tags of the shot's own reference images, keyed by asset id (spec 6.4).
    reference_tags: dict[Annotated[str, Field(min_length=1, max_length=64)], ReferenceTag] = Field(
        default_factory=dict, max_length=32
    )
    # The camera of the shot's location set it is shot from (services/set_design.py); its approved
    # view takes the set slot of the first frame and its per-wall sentence the setting line.
    set_camera: Annotated[str, Field(pattern=r"^cam_[0-9a-f]{8}$")] | None = None


class SceneEntryState(_Strict):
    # Stated explicitly: the first scene of a project must say story_start (spec 8.2).
    link: SceneLink
    props: dict[InstanceId, PropState] = Field(default_factory=dict, max_length=32)
    outfits: dict[Code, Annotated[str, Field(pattern=r"^[a-z0-9_]+$", max_length=64)]] = Field(
        default_factory=dict, max_length=32
    )
    source: Literal["operator"] = "operator"


class ShotStateError(ValueError):
    """A shot or entry state that is well-formed but does not fit its shot or scene (422)."""


def parse_shot_state(data: Mapping[str, Any] | None) -> ShotState:
    """The stored ``shot_state``; an absent one is empty. Raises ``pydantic.ValidationError``."""
    return ShotState.model_validate(dict(data or {}))


def stored_shot_state(data: Any) -> ShotState:
    """Like ``parse_shot_state`` for compile time: a row that no longer validates counts as empty,
    so one bad row can never fail every recompile (write paths validate)."""
    try:
        return parse_shot_state(data if isinstance(data, Mapping) else None)
    except ValueError:
        return ShotState()


def stored_entry_state(data: Any) -> SceneEntryState | None:
    if not isinstance(data, Mapping) or not data:
        return None
    try:
        return SceneEntryState.model_validate(dict(data))
    except ValueError:
        return None


# --- face view (spec 8.4) ----------------------------------------------------------------------

@dataclass(frozen=True)
class FaceView:
    """``view`` is ``front``, ``three_quarter``, ``profile``, ``none`` (no face) or ``unknown``.

    ``side`` is the side of the face toward the camera, as ``camera_view.visible_side``.
    """

    view: Literal["front", "three_quarter", "profile", "none", "unknown"]
    side: Literal["character_left", "character_right"] | None = None


_OTHER_SIDE = {"character_left": "character_right", "character_right": "character_left"}
_TOWARD = {"toward_character_left": "character_left", "toward_character_right": "character_right"}


def face_view(view: CameraView | None, head_turn: str | None) -> FaceView:
    """The face angle from the body view and the head turn: the table of spec 8.4 (D46).

    A head turned toward one side of the body shows the other side of the face: a character seen
    from the front who turns toward their own left shows the camera their right cheek.
    """
    angle = view.angle if view is not None else "unknown"
    turn = head_turn or "unknown"
    if angle == "unknown" or turn == "unknown":
        return FaceView("unknown")
    side = view.visible_side if view is not None else None
    if angle == "front":
        if turn == "forward":
            return FaceView("front")
        if turn in _TOWARD:
            return FaceView("three_quarter", _OTHER_SIDE[_TOWARD[turn]])
        return FaceView("unknown")
    if angle == "back":
        if turn == "over_shoulder_left":
            return FaceView("profile", "character_left")
        if turn == "over_shoulder_right":
            return FaceView("profile", "character_right")
        return FaceView("none")
    assert side in _OTHER_SIDE
    if turn == "forward":
        return FaceView(angle, side)
    if turn not in _TOWARD:
        return FaceView("unknown")
    toward_camera = _TOWARD[turn] == side
    if angle == "three_quarter":
        return FaceView("front") if toward_camera else FaceView("profile", side)
    return FaceView("three_quarter", side) if toward_camera else FaceView("none")


# --- planned regions (spec 8.1, 8.4) -----------------------------------------------------------

_SIZE_REGIONS: dict[str, tuple[str, ...]] = {
    "extreme_wide": ("full_body",),
    "wide": ("full_body",),
    "medium_wide": ("upper_body", "face", "hair_front"),
    "medium": ("upper_body", "face", "hair_front"),
    "two_shot": ("upper_body", "face", "hair_front"),
    "over_the_shoulder": ("upper_body", "face", "hair_front"),
    "medium_close_up": ("face", "hair_front", "upper_body"),
    "close_up": ("face", "hair_front", "upper_body"),
}
_BOTH = {"wrists": ("left_wrist", "right_wrist"), "hands": ("left_hand", "right_hand")}
# Regions the action or composition names. Order matters: a named side wins over both sides.
_REGION_WORDS: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (name, re.compile(pattern, re.IGNORECASE)) for name, pattern in (
        ("left_wrist", r"\bleft wrist\b|cổ tay trái"),
        ("right_wrist", r"\bright wrist\b|cổ tay phải"),
        ("wrists", r"\b(?:wrists?|wristwatch|(?:his|her|their|the) watch)\b|cổ tay|đồng hồ đeo tay"),
        ("left_hand", r"\bleft hand\b|tay trái"),
        ("right_hand", r"\bright hand\b|tay phải"),
        ("hands", r"\bhands?\b|\b(?:holds?|holding|grabs?|grabbing|picks? up|picking up)\b|bàn tay|\bcầm\b|nắm lấy"),
        ("face_eyes", r"\beyes\b|ánh mắt|đôi mắt"),
        ("face_mouth", r"\b(?:mouth|lips|smiles?|smiling)\b|miệng|\bmôi\b"),
        ("hair_back", r"\bturns? around\b|\bturning around\b|from behind|back to (?:the )?camera|quay lưng|quay người"),
        ("feet", r"\b(?:feet|foot|shoes?|sneakers?)\b|bàn chân|\bgiày\b"),
        ("full_body", r"\bfull body\b|\bwhole body\b|toàn thân"),
    )
)


def named_regions(text: str) -> set[str]:
    """Regions a text names: a watch or a wrist, a hand, the eyes, turning around …"""
    found: set[str] = set()
    for name, pattern in _REGION_WORDS:
        if not pattern.search(text or ""):
            continue
        if name in _BOTH:
            sided = {r for r in _BOTH[name] if r in found}
            found |= sided or set(_BOTH[name])
        else:
            found.add(name)
    return found


def _ordered(regions: Iterable[str]) -> list[str]:
    wanted = set(regions)
    return [r for r in REGIONS if r in wanted]


def derived_regions(shot_size: str, composition: str, text: str, view: CameraView | None, head_turn: str | None) -> list[str]:
    """Planned regions when the shot state sets none: the size defaults plus what ``text`` names.

    The hair region follows the body view (profile → side, back → back), and face regions are left
    out when the face view is none, so a back view never plans a face it cannot show.
    """
    if shot_size == "extreme_close_up":
        regions = named_regions(composition) or {"face"}
    else:
        regions = set(_SIZE_REGIONS.get(shot_size, ("upper_body", "face", "hair_front")))
    regions |= named_regions(text)
    angle = view.angle if view is not None else "unknown"
    if "hair_front" in regions and angle in ("profile", "back"):
        regions.discard("hair_front")
        regions.add("hair_side" if angle == "profile" else "hair_back")
    if face_view(view, head_turn).view == "none":
        regions -= FACE_REGIONS
    return _ordered(regions)


# --- intent default (spec 6.4) -----------------------------------------------------------------

_MOVEMENT = re.compile(
    r"\b(?:walk(?:s|ing|ed)?|run(?:s|ning)?|ran|step(?:s|ping|ped)?|cross(?:es|ing|ed)?|enter(?:s|ing|ed)?|"
    r"exit(?:s|ing|ed)?|rush(?:es|ing|ed)?|chase(?:s|d)?|chasing|jump(?:s|ing|ed)?|climb(?:s|ing|ed)?|"
    r"approach(?:es|ing|ed)?|move(?:s|d)?|moving|leaves|leaving)\b|\bđi\b|chạy|bước|lao|nhảy|leo|tiến lại|rời",
    re.IGNORECASE,
)


def default_intent(
    shot_size: str, cast_count: int, action: str, has_dialogue: bool, composition: str, prop_words: Sequence[str]
) -> str:
    """The intent a shot gets when the operator has not set one (spec 6.4, in that order)."""
    if shot_size in ("extreme_wide", "wide") and (cast_count == 0 or cast_count >= 3):
        return "environment_establishing"
    if shot_size in ("wide", "medium_wide") and _MOVEMENT.search(action or ""):
        return "action_wide"
    if cast_count >= 3 and shot_size in ("medium", "medium_wide"):
        return "character_group"
    if has_dialogue and shot_size in ("medium", "two_shot", "over_the_shoulder"):
        return "dialogue"
    if shot_size in ("medium_close_up", "close_up"):
        return "close_up"
    lowered = (composition or "").casefold()
    if shot_size == "extreme_close_up" and any(w and w.casefold() in lowered for w in prop_words):
        return "prop_insert"
    return "dialogue" if has_dialogue else "action_wide"


# --- legacy adapter (spec 14.4) ----------------------------------------------------------------

_L = r"(?:screen[- ]?left|frame[- ]?left|left|bên trái|trái)"
_R = r"(?:screen[- ]?right|frame[- ]?right|right|bên phải|phải)"
_CAM = r"(?:the\s+)?(?:camera|lens|viewer|ống kính|máy quay)"
_PREP = r"(?:(?:toward|towards|to|into|at|sang|về|ra|về phía|vào)\s+)?(?:the\s+)?"
# Verbs start at a word boundary: "returns to the left" is no look, "removes" no movement.
_LOOK_VERB = r"(?<![\w-])(?:looks?|looking|faces?|facing|gazes?|gazing|turns?|turned|nhìn|hướng về|quay về|quay sang)"
_MOVE_VERB = r"(?<![\w-])(?:walks?|walking|moves?|moving|runs?|running|steps?|crosses|crossing|heads?|đi|chạy|bước)"
_LOOK_DIR = re.compile(rf"{_LOOK_VERB}\s+{_PREP}(?:(?P<left>{_L})|(?P<right>{_R})|(?P<camera>{_CAM}))(?![\w-])", re.I)
_LOOK_AT = re.compile(
    r"(?<![\w-])(?:looks?|looking|gazes?|gazing|stares?|staring|nhìn)\b[^,;]*?\b(?:at|vào)\s+"
    r"(?!(?:the\s+)?(?:camera|lens|viewer)\b|ống kính|máy quay)(?P<target>[\w.-]+)",
    re.I,
)
_MOVE_DIR = re.compile(rf"{_MOVE_VERB}\s+{_PREP}(?:(?P<left>{_L})|(?P<right>{_R})|(?P<camera>{_CAM}))(?![\w-])", re.I)
_AWAY = re.compile(r"\baway\b|\bback to (?:the )?camera\b|quay lưng", re.I)
_SIDE = re.compile(
    r"(?<![\w-])(?:(?P<left>screen[- ]?left|frame[- ]?left|left|bên trái)|(?P<right>screen[- ]?right|frame[- ]?right|right|bên phải)|"
    r"(?P<center>screen[- ]?cent(?:er|re)|cent(?:er|re)|middle|chính giữa|giữa))(?![\w-])"
    # "in her right hand" names a body side (the character's own), not a place in the frame (2.1).
    r"(?!\s+(?:hand|wrist|arm|shoulder|foot|leg|eye|ear|cheek|side of (?:his|her|their) body)s?\b)",
    re.I,
)
_VERB_PHRASES = (_LOOK_DIR, _MOVE_DIR, _LOOK_AT)


def _kind(match: re.Match[str] | None) -> str | None:
    if match is None:
        return None
    return next((name for name in ("left", "right", "camera", "center") if match.groupdict().get(name)), None)


@dataclass
class LegacyOrientation:
    screen_position: str = "unknown"
    eyeline_direction: str = "unknown"
    eyeline_target: str | None = None
    movement_direction: str = "unknown"
    # The text says ``away`` / ``back to camera``: a hint to set ``camera_view`` (never mapped).
    view_hint: bool = False


def legacy_orientation(part: str, characters: Sequence[tuple[str, str]] = ()) -> LegacyOrientation:
    """One subject's ``screen_direction`` text mapped where its meaning is proven (spec 14.4).

    The verb class is read from the text itself: a look verb sets the eyeline, a movement verb the
    movement; the parser's single "facing" value is not used. ``characters`` are (code, name)
    pairs for resolving ``looks at KENJI``.
    """
    result = LegacyOrientation()
    look = _LOOK_DIR.search(part)
    if look:
        result.eyeline_direction = {"left": "screen_left", "right": "screen_right", "camera": "camera"}[_kind(look) or ""]
    at = _LOOK_AT.search(part)
    if at:
        target = " ".join(at.group("target").casefold().split())
        result.eyeline_target = next((code for code, name in characters if target in _names(code, name)), None)
    move = _MOVE_DIR.search(part)
    if move:
        result.movement_direction = {"left": "screen_left", "right": "screen_right", "camera": "toward_camera"}[_kind(move) or ""]
    rest = part
    for pattern in _VERB_PHRASES:
        rest = pattern.sub(" ", rest)
    side = _kind(_SIDE.search(rest))
    if side:
        result.screen_position = {"left": "screen_left", "right": "screen_right", "center": "center"}[side]
    result.view_hint = bool(_AWAY.search(part))
    return result


def direction_part(direction: str, code: str, name: str) -> str | None:
    """The part of a direction text about one character, or None."""
    parts = {" ".join(s.casefold().split()): v for s, v in parse_state(direction)}
    key = subject_key_for(code, name, {k: (k, None, None) for k in parts})
    return parts.get(key) if key is not None else None


# --- effective state ---------------------------------------------------------------------------

@dataclass
class EffectiveCharacter:
    code: str
    outfit_id: str | None
    outfit_source: str               # shot_state | scene_entry | carried | active | none
    unlinked_outfit: str             # a legacy ``outfit_overrides`` text not linked to an outfit id
    expression: str | None
    camera_view: CameraView
    head_turn: str
    face_view: FaceView
    screen_position: str
    eyeline_direction: str
    eyeline_target: str | None
    movement_direction: str
    clip_regions: list[str]
    regions_source: str              # shot_state | derived | pov
    opening_regions: list[str]
    sources: dict[str, str] = field(default_factory=dict)
    view_hint: bool = False


@dataclass
class EffectiveShotState:
    intent: str
    intent_source: str               # operator | default
    pov: PovSource | None
    characters: dict[str, EffectiveCharacter]
    reference_tags: dict[str, str]


def effective_state(
    stored: ShotState,
    *,
    cast: Sequence[str],
    names: Mapping[str, str],
    shot_size: str,
    composition: str,
    action: str,
    action_start: str,
    direction: str,
    outfit_overrides: Mapping[str, str],
    outfits: Mapping[str, tuple[str, str]],
    has_dialogue: bool,
    prop_words: Sequence[str],
) -> EffectiveShotState:
    """A field set in the shot state wins; legacy data maps where proven; the rest is a default.

    ``direction`` is the scene-carried screen direction of the shot. ``outfits`` are each
    character's ``(outfit id, source)`` when the shot starts, from the story timeline
    (``services/prop_states.py``, D47); a character without one has no known outfit.
    """
    pairs = [(c, names.get(c, c)) for c in names]
    characters: dict[str, EffectiveCharacter] = {}
    for code in cast:
        own = stored.characters.get(code) or CharacterShotState()
        part = direction_part(direction, code, names.get(code, code)) or ""
        legacy = legacy_orientation(part, pairs)
        sources: dict[str, str] = {}

        def pick(name: str, value: Any, fallback: Any) -> Any:
            sources[name] = "shot_state" if value is not None else ("legacy" if fallback not in (None, "unknown") else "default")
            return value if value is not None else fallback

        view = own.camera_view or CameraView()
        sources["camera_view"] = "shot_state" if own.camera_view is not None else "default"
        head = own.head_turn or "unknown"
        sources["head_turn"] = "shot_state" if own.head_turn is not None else "default"
        position = pick("screen_position", own.screen_position, legacy.screen_position)
        eyeline = own.eyeline
        direction_value = pick("eyeline_direction", eyeline.direction if eyeline else None, legacy.eyeline_direction)
        if eyeline is not None:
            # The operator's eyeline is taken whole: a legacy target never joins it.
            target = eyeline.target
            sources["eyeline_target"] = "shot_state"
        else:
            target = pick("eyeline_target", None, legacy.eyeline_target)
        movement = pick("movement_direction", own.movement_direction, legacy.movement_direction)
        if own.outfit_id is not None:
            outfit_id, outfit_source = own.outfit_id, "shot_state"
        elif code in outfits:
            outfit_id, outfit_source = outfits[code]
        else:
            outfit_id, outfit_source = None, "none"
        unlinked = "" if own.outfit_id is not None else str(outfit_overrides.get(code) or "")
        seen_face = face_view(view, head)
        if stored.pov is not None and stored.pov.character == code:
            # The point-of-view character is the camera: only its own visible regions, no face (8.1.1).
            regions = opening = _ordered(stored.pov.visible_regions)
            regions_source, seen_face = "pov", FaceView("none")
        elif own.clip_regions is not None:
            regions, regions_source = _ordered(own.clip_regions), "shot_state"
            opening = derived_regions(shot_size, composition, action_start, view, head)
        else:
            regions, regions_source = derived_regions(shot_size, composition, action, view, head), "derived"
            opening = derived_regions(shot_size, composition, action_start, view, head)
        characters[code] = EffectiveCharacter(
            code=code, outfit_id=outfit_id, outfit_source=outfit_source, unlinked_outfit=unlinked,
            expression=own.expression, camera_view=view, head_turn=head, face_view=seen_face,
            screen_position=position, eyeline_direction=direction_value, eyeline_target=target,
            movement_direction=movement, clip_regions=regions, regions_source=regions_source,
            opening_regions=opening, sources=sources, view_hint=legacy.view_hint,
        )
    if stored.intent is not None:
        intent, intent_source = stored.intent.value, "operator"
    else:
        intent = default_intent(shot_size, len(cast), action, has_dialogue, composition, prop_words)
        intent_source = "default"
    return EffectiveShotState(
        intent=intent, intent_source=intent_source, pov=stored.pov, characters=characters,
        reference_tags=dict(stored.reference_tags),
    )


# --- validation against the shot (write time) --------------------------------------------------

def check_shot_state(
    state: ShotState,
    *,
    cast: Sequence[str],
    camera_angle: str,
    reference_asset_ids: Sequence[str],
    outfit_ids: Mapping[str, Sequence[str] | None],
    expression_ids: Mapping[str, Sequence[str] | None] | None = None,
    characters: Sequence[str] | None = None,
) -> None:
    """Raise ``ShotStateError`` when a well-formed shot state does not fit its shot.

    ``outfit_ids`` gives each character's outfit ids, None for a version-1 character (it has none);
    ``expression_ids`` likewise its expression ids; ``characters`` every Story Bible character code
    (None skips the checks that need it).
    """
    expression_ids = expression_ids or {}
    for code, own in state.characters.items():
        if code not in cast:
            raise ShotStateError(f"'{code}' is not in this shot's cast")
        if own.outfit_id is not None:
            known = outfit_ids.get(code)
            if known is None:
                raise ShotStateError(f"'{code}' has no outfit ids (Character DNA version 1); use outfit_overrides")
            if own.outfit_id not in known:
                raise ShotStateError(f"'{code}' has no outfit '{own.outfit_id}'")
        if own.expression is not None:
            known = expression_ids.get(code)
            if known is None or own.expression not in known:
                raise ShotStateError(f"'{code}' has no expression '{own.expression}'")
        if own.clip_regions and FACE_REGIONS & set(own.clip_regions):
            if face_view(own.camera_view, own.head_turn).view == "none":
                raise ShotStateError(f"'{code}': a face region is planned but the face is not seen from this view")
    if state.pov is not None:
        if camera_angle != "pov":
            raise ShotStateError("pov is set only on a shot whose camera angle is pov")
        pov_code = state.pov.character
        if pov_code is not None and characters is not None and pov_code not in characters:
            raise ShotStateError(f"pov names '{pov_code}', who is not a Story Bible character")
        if pov_code is not None and (state.characters.get(pov_code) or CharacterShotState()).camera_view is not None:
            raise ShotStateError(f"'{pov_code}' is the point of view: the camera, with no camera_view")
    for asset_id, tag in state.reference_tags.items():
        if asset_id not in reference_asset_ids:
            raise ShotStateError(f"reference tag for '{asset_id}', which is not one of the shot's references")
        if tag.startswith("character:") and tag.split(":", 1)[1] not in cast:
            raise ShotStateError(f"reference tag '{tag}' names a character who is not in the cast")
    check_props(state.props, characters)


def check_props(props: Mapping[str, PropState], characters: Sequence[str] | None) -> None:
    """Prop states of a shot or entry state: people are Story Bible characters, a replacement is a
    later instance of the same prop."""
    for instance_id, prop in props.items():
        if prop.replaces is not None:
            if prop.replaces.split("#")[0] != instance_id.split("#")[0]:
                raise ShotStateError(f"'{instance_id}' replaces '{prop.replaces}', an instance of another prop")
            if int(instance_id.split("#")[1]) <= int(prop.replaces.split("#")[1]):
                raise ShotStateError(f"'{instance_id}' replaces '{prop.replaces}': a replacement is a later instance")
        if characters is not None:
            for name in ("holder", "target_character", "owner"):
                who = getattr(prop, name)
                if who is not None and who not in characters:
                    raise ShotStateError(f"'{instance_id}': {name} '{who}' is not a Story Bible character")


# --- prompt text -------------------------------------------------------------------------------

_SIDE_WORD = {"character_left": "left", "character_right": "right"}


# The face view in screen terms (D46, camera in front of the scene): the side of the face the
# camera sees is the side of the image the face points to. The muse-image model mirrored 13–15 of
# 23 sided frames when only the character's own side was named (2026-10-30, view-following
# experiment), so both are said.
_SCREEN_SIDE = {"character_left": "left", "character_right": "right"}


def screen_terms(view: CameraView, head_turn: str) -> str:
    """Where the face points on screen and which cheek the camera sees ('' when not known)."""
    fv = face_view(view, head_turn)
    if fv.view == "front":
        return "the face points straight at the camera"
    if fv.view in ("three_quarter", "profile") and fv.side in _SCREEN_SIDE:
        side = _SCREEN_SIDE[fv.side]
        return f"the face points toward the {side} side of the image, the character's {side} cheek toward the camera"
    if fv.view == "none":
        return "the face is not visible"
    return ""


def view_sentence(view: CameraView, head_turn: str) -> str:
    """The one view sentence of a character (spec 8.4); '' when the body view is unknown.

    Left and right are the character's own sides, said explicitly because image models read them
    as the viewer's, and followed by the same view in screen terms (``screen_terms``).
    """
    angle = view.angle
    if angle == "unknown":
        return ""
    side = _SIDE_WORD.get(view.visible_side or "", "")
    body = {
        "front": "seen from the front",
        "three_quarter": f"seen in three-quarter view, the {side} side of the body toward the camera",
        "profile": f"seen in profile, the {side} side of the body toward the camera",
        "back": "seen from behind",
    }[angle]
    turn = {
        "toward_character_left": "head turned to the character's own left",
        "toward_character_right": "head turned to the character's own right",
        "over_shoulder_left": "head turned back over the left shoulder (the character's own left)",
        "over_shoulder_right": "head turned back over the right shoulder (the character's own right)",
    }.get(head_turn, "")
    text = f"{body}, {turn}" if turn else body
    screen = screen_terms(view, head_turn)
    return f"{text}; {screen}" if screen else text


_POSITION_TEXT = {"screen_left": "screen-left", "center": "center", "screen_right": "screen-right"}
_EYELINE_TEXT = {"screen_left": "looks screen-left", "screen_right": "looks screen-right", "camera": "looks at the camera",
                 "up": "looks up", "down": "looks down"}
_MOVEMENT_TEXT = {"screen_left": "moves screen-left", "screen_right": "moves screen-right",
                  "toward_camera": "moves toward the camera", "away_from_camera": "moves away from the camera",
                  "stationary": "stays in place"}


def orientation_text(character: EffectiveCharacter, names: Mapping[str, str]) -> str:
    """Position, eyeline and movement in the ``screen_direction`` grammar (``screen-right, looks …``)."""
    parts = []
    if character.screen_position in _POSITION_TEXT:
        parts.append(_POSITION_TEXT[character.screen_position])
    look = _EYELINE_TEXT.get(character.eyeline_direction, "")
    if character.eyeline_target:
        target = names.get(character.eyeline_target, character.eyeline_target)
        look = f"{look} at {target}" if look else f"looks at {target}"
    if look:
        parts.append(look)
    if character.movement_direction in _MOVEMENT_TEXT:
        parts.append(_MOVEMENT_TEXT[character.movement_direction])
    return ", ".join(parts)


def merged_direction(direction: str, stored: ShotState, effective: EffectiveShotState, names: Mapping[str, str]) -> str:
    """The shot's screen-direction text with the shot state's own orientation fields applied.

    For a character whose shot state sets a position, eyeline or movement, the shot state wins
    (spec 14.4): its legacy part is replaced by the structured one. Others keep the legacy text,
    so a shot without a shot state keeps its direction byte for byte.
    """
    overridden = {
        code for code, own in stored.characters.items()
        if code in effective.characters and (own.screen_position is not None or own.eyeline is not None
                                             or own.movement_direction is not None)
    }
    if not overridden:
        return direction
    keys = {code: {*_names(code, names.get(code, code))} for code in overridden}
    kept: list[str] = []
    # The subject as the text wrote it ("CONAN"), so the side-flip lint still matches across cuts.
    subjects: dict[str, str] = {}
    for subject, value in parse_state(direction):
        key = " ".join(subject.casefold().split())
        code = next((c for c, k in keys.items() if key in k), None)
        if code is None:
            kept.append(f"{subject}: {value}" if value else subject)
        else:
            subjects.setdefault(code, subject)
    added = []
    for code in sorted(overridden, key=lambda c: list(effective.characters).index(c)):
        text = orientation_text(effective.characters[code], names)
        if text:
            added.append(f"{subjects.get(code, names.get(code, code))}: {text}")
    return "; ".join([*kept, *added])


# --- lint (spec 8.1.1, 8.4, 14.4) ----------------------------------------------------------------

_VIEW_WORDS = re.compile(
    r"\bbehind\b|\bfrom behind\b|\bback to\b|\bover the shoulder\b|\bprofile\b|quay lưng|từ phía sau", re.I
)
VIEW_SIZES = frozenset({"medium_close_up", "close_up", "extreme_close_up"})


@dataclass(frozen=True)
class StateIssue:
    code: str
    severity: Literal["blocker", "warning"]
    message: str
    field: str


def lint_shot_state(
    stored: ShotState,
    effective: EffectiveShotState,
    *,
    camera_angle: str,
    shot_size: str,
    composition: str,
    action: str,
    outfit_overrides: Mapping[str, str],
    names: Mapping[str, str],
) -> list[StateIssue]:
    issues: list[StateIssue] = []
    if camera_angle == "pov" and stored.pov is None:
        issues.append(StateIssue(
            "POV_SOURCE_MISSING", "blocker",
            "Shot góc nhìn nhân vật chưa cho biết ai đang nhìn: chọn nhân vật đó, hoặc một người không tên.",
            "shot_state.pov",
        ))
    pov_code = stored.pov.character if stored.pov is not None else None
    words = _VIEW_WORDS.search(f"{composition} {action}") is not None
    unspecified = [
        names.get(code, code) for code, c in effective.characters.items()
        if code != pov_code and c.camera_view.angle == "unknown"
        and (shot_size in VIEW_SIZES or c.view_hint or words)
    ]
    if unspecified:
        issues.append(StateIssue(
            "CHARACTER_VIEW_UNSPECIFIED", "warning",
            f"Chưa chọn máy quay nhìn nhân vật từ phía nào (chính diện, nghiêng, sau lưng…): {', '.join(unspecified)}.",
            "shot_state.characters",
        ))
    twice = [names.get(c, c) for c, own in stored.characters.items() if own.outfit_id is not None and outfit_overrides.get(c)]
    if twice:
        issues.append(StateIssue(
            "OUTFIT_DEFINED_TWICE", "warning",
            f"Trang phục được đặt ở hai chỗ (trạng thái nhân vật của shot và trang phục thay thế); dùng trạng thái của shot: {', '.join(twice)}.",
            "shot_state.characters",
        ))
    return issues


def pruned_shot_state(data: Any, *, cast: Sequence[str], reference_asset_ids: Sequence[str]) -> Any:
    """A stored shot state without the characters who left the cast and the tags of images that
    are no longer the shot's references (they would mean nothing, and fail the next write)."""
    if not isinstance(data, Mapping):
        return data
    result = dict(data)
    if isinstance(data.get("characters"), Mapping):
        result["characters"] = {c: v for c, v in data["characters"].items() if c in cast}
    if isinstance(data.get("reference_tags"), Mapping):
        result["reference_tags"] = {
            a: t for a, t in data["reference_tags"].items()
            if a in reference_asset_ids and not (isinstance(t, str) and t.startswith("character:") and t[10:] not in cast)
        }
    return result


def remap_reference_tags(data: Any, asset_map: Mapping[str, str]) -> Any:
    """A stored shot state with its reference-tag asset ids remapped (duplication, restore).

    Tags of assets that were not copied are dropped, as the shot's ``reference_asset_ids`` are.
    """
    if not isinstance(data, Mapping) or not isinstance(data.get("reference_tags"), Mapping):
        return data
    tags = {asset_map[a]: t for a, t in data["reference_tags"].items() if a in asset_map}
    return {**data, "reference_tags": tags}


__all__ = [
    "BODY_PARTS", "CameraView", "CharacterShotState", "EffectiveCharacter", "EffectiveShotState", "FaceView",
    "INTENTS", "PROP_STATES", "PropState", "REGIONS", "SceneEntryState", "ShotState", "ShotStateError",
    "check_props", "check_shot_state", "default_intent", "derived_regions", "effective_state", "face_view", "legacy_orientation",
    "lint_shot_state", "merged_direction", "named_regions", "orientation_text", "parse_shot_state", "pruned_shot_state",
    "remap_reference_tags", "screen_terms", "stored_entry_state", "stored_shot_state", "view_sentence",
]
