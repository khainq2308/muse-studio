"""Set design of a location: a layout written wall by wall, a floor plan and camera positions (P2 of
docs/research/2026-12-11-set-design-workflow.md).

Stored in the location entry's ``mutable_attributes["set"]``, like a character's DNA profile, so
project duplication and backup restore carry it with the entry (they remap its asset ids here).

What the P0 run (docs/evidence/muse2api/2026-12-11-set-design-p0.md) decided:

- A camera view is drawn from the floor plan **and** a per-wall sentence (what is straight ahead, on
  either side and behind the camera). The plan alone gave the right room in the wrong space; the
  sentence alone gave the right space in another room. An earlier eye-level view sent with the plan
  was copied instead of turned.
- The layout is written in compass terms. "Screen-left" and "behind the camera" are true for one
  camera only, and on a reverse shot that text won over the view image.

Pure functions; no database or provider access.
"""
from __future__ import annotations

import json
import re
import uuid
from collections.abc import Iterable, Mapping, Sequence
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

SET_KEY = "set"
SCHEMA_VERSION = 1
MAX_CAMERAS = 12
MAX_WALL_CHARS = 600

# The eight compass sides of a room: four walls and four corners, by bearing (north = 0).
SIDES: tuple[str, ...] = (
    "north", "north_east", "east", "south_east", "south", "south_west", "west", "north_west",
)
BEARING = {side: 45 * i for i, side in enumerate(SIDES)}
Side = Literal["north", "north_east", "east", "south_east", "south", "south_west", "west", "north_west"]
CameraHeight = Literal["eye_level", "high", "low"]
CameraLens = Literal["wide", "normal", "tele"]

_HEIGHT_WORDS = {
    "eye_level": "at eye level",
    "high": "from high up, looking slightly down",
    "low": "from low down, looking slightly up",
}
_LENS_WORDS = {"wide": "a wide lens", "normal": "a normal lens", "tele": "a long lens"}


def side_name(side: str) -> str:
    """'north_east' -> 'NORTH-EAST wall' style label without the noun: 'NORTH-EAST'."""
    return side.replace("_", "-").upper()


def _place(side: str) -> str:
    return f"the {side_name(side)} {'corner' if '_' in side else 'wall'}"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SetCamera(_Strict):
    id: str = Field(pattern=r"^cam_[0-9a-f]{8}$")
    label: str = Field(min_length=1, max_length=16)
    # Position on the floor plan, 0–1 from the left (west) and the top (north) edge; None when the
    # camera was placed in words only.
    x: float | None = Field(default=None, ge=0, le=1)
    y: float | None = Field(default=None, ge=0, le=1)
    facing: Side
    # Where it stands, in words ("near the middle of the NORTH wall"); derived from x/y when empty.
    position: str = Field(default="", max_length=200)
    height: CameraHeight = "eye_level"
    lens: CameraLens = "normal"
    view_asset_id: str | None = Field(default=None, max_length=64)
    # Only an approved view is attached to first frames.
    view_approved: bool = False


class SetDesign(_Strict):
    schema_version: Literal[1] = 1
    # What stands on each wall and in each corner, in compass terms.
    walls: dict[Side, str] = Field(default_factory=dict)
    floor_plan_asset_id: str | None = Field(default=None, max_length=64)
    cameras: list[SetCamera] = Field(default_factory=list, max_length=MAX_CAMERAS)


def new_camera_id() -> str:
    return f"cam_{uuid.uuid4().hex[:8]}"


def stored_set(attributes: Mapping[str, Any] | None) -> SetDesign | None:
    """The location's set design, or None when it has none (or a value this version cannot read)."""
    raw = (attributes or {}).get(SET_KEY)
    if not isinstance(raw, Mapping):
        return None
    try:
        return SetDesign.model_validate(dict(raw))
    except ValidationError:
        return None


def with_set(attributes: Mapping[str, Any] | None, design: SetDesign) -> dict[str, Any]:
    return {**dict(attributes or {}), SET_KEY: design.model_dump(mode="json")}


def find_camera(design: SetDesign | None, camera_id: str | None) -> SetCamera | None:
    if design is None or not camera_id:
        return None
    return next((c for c in design.cameras if c.id == camera_id), None)


def next_label(design: SetDesign) -> str:
    used = {c.label for c in design.cameras}
    n = 1
    while f"C{n}" in used:
        n += 1
    return f"C{n}"


# --- asset ids (duplication, backup restore) -----------------------------------------------------

def set_asset_ids(attributes: Mapping[str, Any] | None) -> list[str]:
    """Every asset id the set design names: the floor plan and the camera views."""
    raw = (attributes or {}).get(SET_KEY)
    if not isinstance(raw, Mapping):
        return []
    ids = [raw.get("floor_plan_asset_id")]
    ids += [c.get("view_asset_id") for c in raw.get("cameras") or [] if isinstance(c, Mapping)]
    return [i for i in dict.fromkeys(ids) if isinstance(i, str) and i]


def remap_set_assets(attributes: Any, asset_map: Mapping[str, str]) -> Any:
    """A copy of ``mutable_attributes`` with the set's asset ids mapped; an image that was not copied
    is dropped (its camera keeps its place, without a view)."""
    if not isinstance(attributes, Mapping) or not isinstance(attributes.get(SET_KEY), Mapping):
        return attributes
    raw = json.loads(json.dumps(attributes[SET_KEY]))
    plan = raw.get("floor_plan_asset_id")
    raw["floor_plan_asset_id"] = asset_map.get(plan) if plan else None
    for camera in raw.get("cameras") or []:
        if isinstance(camera, dict) and camera.get("view_asset_id"):
            mapped = asset_map.get(camera["view_asset_id"])
            camera["view_asset_id"] = mapped
            camera["view_approved"] = bool(mapped and camera.get("view_approved"))
    return {**attributes, SET_KEY: raw}


def detach_set_asset(attributes: Any, asset_id: str) -> Any:
    """``mutable_attributes`` without a deleted asset in the set: the plan or the camera's view (and
    its approval) is cleared, as when an image was not copied."""
    keep = {a: a for a in set_asset_ids(attributes) if a != asset_id}
    return remap_set_assets(attributes, keep)


def carry_set(existing: Mapping[str, Any] | None, incoming: Mapping[str, Any] | None) -> dict[str, Any]:
    """``incoming`` attributes with the existing set design kept when the writer did not send one
    (a Story Bible editor or a script re-import knows nothing of it)."""
    result = dict(incoming or {})
    if SET_KEY not in result and isinstance((existing or {}).get(SET_KEY), Mapping):
        result[SET_KEY] = (existing or {})[SET_KEY]
    return result


# --- words --------------------------------------------------------------------------------------

def _clean(value: Any) -> str:
    return " ".join(str(value or "").split()).strip(" .;")


def walls_layout(design: SetDesign) -> str:
    """The layout in compass terms: 'NORTH wall: …. NORTH-EAST corner: ….' in compass order."""
    parts = [f"{side_name(s)} {'corner' if '_' in s else 'wall'}: {_clean(design.walls[s])}"
             for s in SIDES if _clean(design.walls.get(s))]
    return ". ".join(parts)


def position_text(camera: SetCamera) -> str:
    """Where the camera stands: its words, or the part of the room its plan position falls in."""
    if _clean(camera.position):
        return _clean(camera.position)
    if camera.x is None or camera.y is None:
        return "inside the room"
    row = "north" if camera.y < 1 / 3 else ("south" if camera.y > 2 / 3 else "")
    col = "west" if camera.x < 1 / 3 else ("east" if camera.x > 2 / 3 else "")
    if row and col:
        return f"in the {row.upper()}-{col.upper()} part of the room"
    if row or col:
        return f"near the {(row or col).upper()} wall"
    return "in the middle of the room"


def _relative(side: str, facing: str) -> int:
    return (BEARING[side] - BEARING[facing]) % 360


_WORDING: tuple[tuple[int, str, str], ...] = (
    (0, "Straight ahead is {}.", "straight ahead"),
    (315, "Ahead on the screen-left is {}.", "ahead on the screen-left"),
    (45, "Ahead on the screen-right is {}.", "ahead on the screen-right"),
    (270, "On the screen-left is {}.", "on the screen-left"),
    (90, "On the screen-right is {}.", "on the screen-right"),
    (225, "Close to the camera at the left edge, partly visible: {}.", "at the left edge, if visible"),
    (135, "Close to the camera at the right edge, partly visible: {}.", "at the right edge, if visible"),
    (180, "Behind the camera, not visible: {}.", ""),
)


# A compass word inside a wall's text ("the coat rack on the east side of the door"), on its own:
# not part of a diagonal such as "north-east", which names a corner.
_COMPASS_WORD = re.compile(r"(?<![\w-])(north|south|east|west)(ern)?(?![\w-])", re.I)
_SCREEN_WORDS = {
    270: "screen-left", 90: "screen-right", 0: "far", 180: "near",
    315: "ahead-left", 45: "ahead-right", 225: "near-left", 135: "near-right",
}


def screen_directions(text: str, facing: str) -> str:
    """``text`` with each compass word also said as this camera sees it.

    The wall a text belongs to is placed on screen by ``camera_sentence``, but the compass words
    inside it are not: with the camera looking SOUTH, "the coat rack on the east side of the door"
    was drawn on the right of the door, where EAST is on the left (2026-12-17). Each word keeps its
    compass name in brackets: "on the screen-left (east) side of the door".
    """
    def swap(match: re.Match[str]) -> str:
        word = match.group(0)
        where = _SCREEN_WORDS.get(_relative(match.group(1).lower(), facing))
        return f"{where} ({word})" if where else word

    return _COMPASS_WORD.sub(swap, text)


def _placed(design: SetDesign, camera: SetCamera) -> dict[int, list[str]]:
    placed: dict[int, list[str]] = {}
    for side in SIDES:
        text = _clean(design.walls.get(side))
        if text:
            text = screen_directions(text, camera.facing)
            placed.setdefault(_relative(side, camera.facing), []).append(f"{_place(side)}: {text}")
    return placed


def camera_sentence(design: SetDesign, camera: SetCamera) -> str:
    """What the camera sees, side by side, derived from its facing and the wall-by-wall layout.

    Straight ahead, ahead to either side, either side, close to the camera at either edge, and what
    is behind it and not visible. Sides with no text are left out. Every wall is named once, so the
    first frame and the video say the room with this sentence alone.
    """
    placed = _placed(design, camera)
    head = (
        f"Camera {camera.label} stands {position_text(camera)} and looks {side_name(camera.facing)}, "
        f"{_HEIGHT_WORDS[camera.height]}, with {_LENS_WORDS[camera.lens]}."
    )
    lines = [head] + [template.format("; ".join(placed[angle])) for angle, template, _ in _WORDING if angle in placed]
    return " ".join(lines)


def camera_view_items(design: SetDesign, camera: SetCamera) -> list[str]:
    """The parts of the set this camera can see, one per side ("on the screen-left: the EAST wall: …"),
    for the first-frame check; what stands behind it is left out."""
    placed = _placed(design, camera)
    return [f"{where}: {text}" for angle, _, where in _WORDING if where and angle in placed for text in placed[angle]]


def behind_sides(facing: str) -> list[str]:
    """The sides behind a camera: the wall or corner opposite its facing."""
    return [s for s in SIDES if _relative(s, facing) == 180]


def visible_sides(facing: str) -> list[str]:
    return [s for s in SIDES if _relative(s, facing) != 180]


def floor_plan_prompt(name: str, design: SetDesign, *, has_reference: bool) -> str:
    """A 90° orthographic cutaway of the room from directly above, north at the top (P0: 1/1)."""
    reference = (
        " It is the same room as the attached set reference image: keep every object, its colours and its place."
        if has_reference else ""
    )
    return (
        f"Floor plan of {name} seen from directly above: a true 90-degree orthographic view straight down, "
        "roof and ceiling removed, every wall cut at the same low height, the whole room visible at one scale, "
        "like a 3D cutaway dollhouse seen exactly from above. NORTH is at the TOP of the image, WEST on the "
        f"left, EAST on the right, SOUTH at the bottom.{reference}\n"
        f"Layout: {walls_layout(design)}.\n"
        "No people. No text, labels, arrows, compass or numbers. No perspective, no vanishing points, no tilt: "
        "straight down."
    )


def set_view_prompt(name: str, design: SetDesign, camera: SetCamera, lighting: str) -> str:
    """One eye-level view of the empty set from ``camera``, drawn from the floor plan alone (P0: 3/3)."""
    lines = [
        # The plan is always the last image: the style image, when there is one, comes first.
        f"The last attached image is the floor plan of {name} seen from directly above, with NORTH at the "
        "TOP: it is the only map of where the walls, the doors, the windows and the furniture are. Do not copy "
        "its top-down view.",
        f"Draw one view inside {name} as a film background plate, with no people. {camera_sentence(design, camera)}",
    ]
    if _clean(lighting):
        lines.append(f"Lighting: {_clean(lighting)}.")
    lines.append(
        "Draw only what this camera can see from where it stands. No people. No text, labels, arrows or map; "
        "not a top-down view."
    )
    return "\n".join(lines)


# --- lint ---------------------------------------------------------------------------------------

# Things a set holds that a shot may name; the words of SET_ELEMENTS plus furniture.
_OBJECT_WORDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("door", ("door", "doorway", "entrance")),
    ("window", ("window",)),
    ("desk", ("desk",)),
    ("table", ("table",)),
    ("fireplace", ("fireplace", "hearth", "mantel")),
    ("armchair", ("armchair",)),
    ("sofa", ("sofa", "couch")),
    ("bookshelves", ("bookshelf", "bookshelves", "bookcase", "shelves")),
    ("bed", ("bed",)),
    ("stairs", ("stairs", "staircase", "stairway")),
    ("counter", ("counter",)),
    ("bench", ("bench",)),
    ("cabinet", ("cabinet", "cupboard", "wardrobe")),
    ("sink", ("sink",)),
    ("stove", ("stove", "oven")),
    ("fridge", ("fridge", "refrigerator")),
    ("mirror", ("mirror",)),
    ("television", ("television", "tv")),
    ("clock", ("clock",)),
    ("lamp", ("lamp",)),
    ("piano", ("piano",)),
    ("stall", ("stall",)),
)


def _names(text: str, words: Iterable[str]) -> bool:
    return any(re.search(rf"\b{re.escape(w)}(?:e?s)?\b", text or "", re.I) for w in words)


def behind_camera_issues(design: SetDesign, camera: SetCamera, shot_texts: Sequence[str]) -> list[tuple[str, str]]:
    """``(code, message)`` when a shot names a set object that, for its camera, stands only behind it
    (P0: "facing screen-right toward the desk" on a camera with the desk behind it)."""
    text = " ".join(t for t in shot_texts if t)
    behind = " ".join(_clean(design.walls.get(s)) for s in behind_sides(camera.facing))
    seen = " ".join(_clean(design.walls.get(s)) for s in visible_sides(camera.facing))
    issues: list[tuple[str, str]] = []
    for element, words in _OBJECT_WORDS:
        if _names(text, words) and _names(behind, words) and not _names(seen, words):
            issues.append((
                "SET_CAMERA_BEHIND",
                f"Shot nhắc tới '{element}', nhưng với máy {camera.label} (nhìn về "
                f"{side_name(camera.facing)}) '{element}' nằm sau lưng máy, không thấy được. Đổi máy hoặc sửa "
                "Bố cục/hành động của shot.",
            ))
    return issues


# --- camera suggestion ---------------------------------------------------------------------------

# How much a named set object counts toward a camera by where the camera sees it: ahead (straight
# or to either side ahead), at either side, or at an edge close to the camera. Behind counts against.
_SEEN_WEIGHT: dict[int, int] = {0: 3, 315: 3, 45: 3, 270: 2, 90: 2, 225: 1, 135: 1}
_BEHIND_WEIGHT = -3


class CameraFit(BaseModel):
    """How well one camera frames the set objects a shot names."""

    camera_id: str
    score: float
    seen: list[str]
    behind: list[str]


def camera_fit(design: SetDesign, camera: SetCamera, shot_texts: Sequence[str]) -> CameraFit:
    """Score a camera for a shot: each set object the shot names counts by where the camera sees it
    (ahead most, the sides less, the near edges least) and against it when it stands only behind
    the camera. An approved camera view adds a little, as it keeps the room steady in the frame."""
    text = " ".join(t for t in shot_texts if t)
    seen: list[str] = []
    behind: list[str] = []
    score = 0.0
    for element, words in _OBJECT_WORDS:
        if not _names(text, words):
            continue
        weights = [
            _SEEN_WEIGHT.get(_relative(side, camera.facing), 0)
            for side in SIDES
            if _names(_clean(design.walls.get(side)), words)
        ]
        if not weights:
            continue  # the set does not say where it is
        if max(weights) > 0:
            seen.append(element)
            score += max(weights)
        else:
            behind.append(element)
            score += _BEHIND_WEIGHT
    if camera.view_approved:
        score += 0.5
    return CameraFit(camera_id=camera.id, score=score, seen=seen, behind=behind)


def suggest_camera(design: SetDesign, shot_texts: Sequence[str]) -> CameraFit | None:
    """The camera that sees most of the set objects a shot names, with nothing it names behind it;
    None when no camera sees any of them (the shot names nothing the set places)."""
    fits = [camera_fit(design, camera, shot_texts) for camera in design.cameras]
    usable = [fit for fit in fits if fit.seen and not fit.behind]
    return max(usable, key=lambda fit: fit.score, default=None)
