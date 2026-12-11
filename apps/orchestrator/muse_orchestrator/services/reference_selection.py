"""Which reference images a request sends, and why (docs/CHARACTER_DNA_SPEC.md 6.3–6.6; step 1C).

One policy per request type, each within its cap (6.1):

- **Still image (4):** the style image, then **every** image the operator attached to the shot, never
  dropped or cut, then the remaining slots in the order of the shot's intent (6.4).
- **Video (3, besides the first frame):** operator images tagged for a character or a prop, or untagged;
  then identity images by importance; a ``prop_insert`` puts the prop sheet first.
- **Check (3, besides the checked frame):** identity images of the characters judged, by importance;
  the scene master only when the set is checked and at most one character is.

Operator images over the cap are refused before anything is sent (``OPERATOR_REFERENCES_EXCEED_BUDGET``);
exactly at the cap they are sent with ``OPERATOR_REFERENCES_FILL_BUDGET``. Automatic images that do not
fit are left out by priority and recorded as ``text_only`` coverage with the reason ``budget``. Every
selection records each image's slot class and reason, and each cast member's coverage (6.6). Pure.
"""
from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, field
from typing import Any, Literal

MAX_STILL = 4
MAX_VIDEO = 3
MAX_CHECK = 3
EXCEED = "OPERATOR_REFERENCES_EXCEED_BUDGET"
FILL = "OPERATOR_REFERENCES_FILL_BUDGET"
SlotClass = Literal["style", "operator_shot", "character", "scene_master", "set_view", "location", "prop", "group"]


@dataclass(frozen=True)
class CastMember:
    """A cast member as the selection sees it (6.3); ``identity`` is the image of their identity slot
    (face sheet or turnaround in typed mode, the entry's first image in legacy mode)."""

    code: str
    score: int
    identity: str | None
    identity_kind: str = "legacy"        # face_sheet | turnaround | legacy
    speaks: bool = False
    acts: bool = False                   # subject of the action
    in_frame: bool = True

    @property
    def critical(self) -> bool:
        return self.score >= 3


@dataclass(frozen=True)
class Slot:
    asset_id: str
    slot_class: SlotClass
    reason: str
    character: str | None = None


@dataclass
class Selection:
    slots: list[Slot] = field(default_factory=list)
    # Per cast member: reference (full_reference | group_reference | text_only), its reason, and the
    # planned visibility (in_frame | out_of_frame).
    coverage: dict[str, dict[str, str]] = field(default_factory=dict)
    warning: str | None = None           # FILL
    error: str | None = None             # EXCEED: nothing may be sent

    @property
    def asset_ids(self) -> list[str]:
        return [s.asset_id for s in self.slots]

    def record(self) -> dict[str, Any]:
        """The stored form (request records, job and check snapshots)."""
        return {"slots": [asdict(s) for s in self.slots], "coverage": self.coverage,
                "warning": self.warning, "error": self.error}


def operator_tag(tags: Mapping[str, str], asset_id: str) -> str:
    """An operator image's role (6.4); untagged images count as ``pose``."""
    return tags.get(asset_id, "pose")


# --- importance (6.3) ----------------------------------------------------------------------------

_EDGE = re.compile(r"\b(?:edge|out of focus|blurred|blurry|far background|in the background)\b|mép khung|(?<!\w)mờ(?!\w)", re.I)
CLOSE_SIZES = frozenset({"medium_close_up", "close_up", "extreme_close_up"})


def _mentions(text: str, words: Sequence[str]) -> int | None:
    """Index of the first mention of any of ``words`` in ``text``, or None."""
    lowered = (text or "").casefold()
    hits = [m.start() for w in words if w for m in [re.search(rf"(?<!\w){re.escape(w.casefold())}(?!\w)", lowered)] if m]
    return min(hits) if hits else None


def importance(
    code: str, words: Sequence[str], *, cast: Sequence[str], cast_words: Mapping[str, Sequence[str]],
    action: str, composition: str, speakers: Sequence[str], face_planned: bool, shot_size: str,
    holds_key_prop: bool,
) -> tuple[int, bool]:
    """``(score, acts)``: subject of the action +3, speaks +2, face planned at medium close-up or
    tighter +2, holds a key prop +1, first in the composition +1, only at the edge or out of focus −2."""
    score = 0
    acts = _mentions(action, words) is not None
    if acts:
        score += 3
    if code in speakers:
        score += 2
    if face_planned and shot_size in CLOSE_SIZES:
        score += 2
    if holds_key_prop:
        score += 1
    first = min(
        ((c, _mentions(composition, cast_words.get(c, ()))) for c in cast),
        key=lambda item: (item[1] is None, item[1] if item[1] is not None else 0),
        default=(None, None),
    )
    if first[0] == code and first[1] is not None:
        score += 1
    for clause in re.split(r"[;,]", composition or ""):
        if _mentions(clause, words) is not None and _EDGE.search(clause):
            score -= 2
            break
    return score, acts


def by_importance(cast: Sequence[CastMember]) -> list[CastMember]:
    """Highest score first; ties keep the cast order."""
    return [m for _, m in sorted(enumerate(cast), key=lambda item: (-item[1].score, item[0]))]


# --- the three policies --------------------------------------------------------------------------

class _Builder:
    def __init__(self, cap: int) -> None:
        self.cap = cap
        self.selection = Selection()
        self.left_out: dict[str, str] = {}   # character -> asset that did not fit

    def full(self) -> bool:
        return len(self.selection.slots) >= self.cap

    def add(self, asset_id: str | None, slot_class: SlotClass, reason: str, character: str | None = None) -> bool:
        if not asset_id or asset_id in self.selection.asset_ids:
            return False
        if self.full():
            if character is not None:
                self.left_out.setdefault(character, asset_id)
            return False
        self.selection.slots.append(Slot(asset_id, slot_class, reason, character))
        return True


def _operator_slots(b: _Builder, operator: Sequence[str], tags: Mapping[str, str], *, video: bool) -> set[str]:
    """Add the operator's images; return the slot classes they cover (layout, character:…, prop:…)."""
    covered: set[str] = set()
    sent = [a for a in dict.fromkeys(operator) if a and a not in b.selection.asset_ids]
    if video:
        # Untagged images go to video as today; images tagged pose or layout are still-image only.
        sent = [a for a in sent if a not in tags or operator_tag(tags, a).startswith(("character:", "prop:"))]
    total = len(sent) + len(b.selection.slots)
    if total > b.cap:
        b.selection.error = EXCEED
        return covered
    if total == b.cap and sent:
        b.selection.warning = FILL
    for asset_id in sent:
        tag = operator_tag(tags, asset_id)
        character = tag.split(":", 1)[1] if tag.startswith("character:") else None
        b.selection.slots.append(Slot(asset_id, "operator_shot", f"operator image ({tag})", character))
        covered.add("scene_master" if tag == "layout" else tag)
    return covered


def _coverage(b: _Builder, cast: Sequence[CastMember], group: str | None, group_members: Sequence[str]) -> None:
    ids = b.selection.asset_ids
    tagged = {s.character for s in b.selection.slots if s.slot_class == "operator_shot" and s.character}
    for member in cast:
        planned = "in_frame" if member.in_frame else "out_of_frame"
        if member.code in tagged or (member.identity and member.identity in ids):
            b.selection.coverage[member.code] = {"reference": "full_reference", "reason": member.identity_kind, "planned": planned}
        elif group and group in ids and member.code in group_members:
            b.selection.coverage[member.code] = {"reference": "group_reference", "reason": "group sheet", "planned": planned}
        else:
            reason = "budget" if member.code in b.left_out else ("no_reference" if not member.identity else "not_selected")
            b.selection.coverage[member.code] = {"reference": "text_only", "reason": reason, "planned": planned}


def select_still(
    *, intent: str, style: str | None, operator: Sequence[str], tags: Mapping[str, str],
    cast: Sequence[CastMember], master: str | None, location: str | None, prop_sheets: Sequence[str],
    group: str | None = None, group_members: Sequence[str] = (), set_view: str | None = None,
) -> Selection:
    """``set_view``: the approved view of the shot's set camera; it takes the set slot before the
    scene master and the location sheet (services/set_design.py)."""
    b = _Builder(MAX_STILL)
    b.add(style, "style", "style image")
    covered = _operator_slots(b, operator, tags, video=False)
    if b.selection.error:
        return b.selection
    ranked = by_importance(cast)
    critical = [m for m in ranked if m.critical]

    def identities(members: Sequence[CastMember], reason: str) -> None:
        for m in members:
            if m.in_frame and f"character:{m.code}" not in covered:
                b.add(m.identity, "character", f"{reason}: {m.identity_kind}", m.code)

    def set_image() -> None:
        if "scene_master" in covered:
            return
        if set_view:
            b.add(set_view, "set_view", "camera view of the set")
        elif master:
            b.add(master, "scene_master", "scene master frame")
        else:
            b.add(location, "location", "location sheet (no scene master)")

    def key_prop() -> None:
        for asset_id in prop_sheets[:1]:
            if not any(c.startswith("prop:") for c in covered):
                b.add(asset_id, "prop", "key prop sheet")

    def group_sheet() -> None:
        b.add(group, "group", "group sheet")

    order = {
        "environment_establishing": [set_image, group_sheet, lambda: identities(critical, "critical character")],
        "character_group": [group_sheet, lambda: identities(critical, "critical character"), set_image],
        "action_wide": [lambda: identities([m for m in ranked if m.acts], "acting character"), set_image, key_prop],
        "dialogue": [lambda: identities([m for m in ranked if m.speaks] or critical, "speaker"), set_image],
        "close_up": [lambda: identities(ranked[:1], "character in frame"), key_prop, set_image],
        "prop_insert": [key_prop, set_image],
    }.get(intent, [set_image])
    for step in order:
        step()
    # The intent sets the priority, not an exclusion: slots still free take the rest of the cast by
    # importance, then the set image (a reading of 6.4, ARCHITECTURE "Reference selection").
    identities(ranked, "cast by importance")
    set_image()
    # The rest of the cast is recorded as left out, so coverage can say "budget" for them.
    for m in ranked:
        if m.identity and m.identity not in b.selection.asset_ids and f"character:{m.code}" not in covered and b.full():
            b.left_out.setdefault(m.code, m.identity)
    _coverage(b, cast, group, group_members)
    return b.selection


def select_video(
    *, intent: str, first_frame: str | None, operator: Sequence[str], tags: Mapping[str, str],
    cast: Sequence[CastMember], prop_sheets: Sequence[str],
) -> Selection:
    b = _Builder(MAX_VIDEO)
    covered = _operator_slots(b, [a for a in operator if a != first_frame], tags, video=True)
    if b.selection.error:
        return b.selection
    if intent == "prop_insert" and not any(c.startswith("prop:") for c in covered):
        for asset_id in prop_sheets[:1]:
            b.add(asset_id, "prop", "key prop sheet (prop insert)")
    for m in by_importance(cast):
        if m.in_frame and f"character:{m.code}" not in covered and m.identity != first_frame:
            b.add(m.identity, "character", f"identity: {m.identity_kind}", m.code)
    _coverage(b, cast, None, ())
    return b.selection


def select_check(
    *, cast: Sequence[CastMember], master: str | None, location: str | None, set_checked: bool,
    set_view: str | None = None,
) -> Selection:
    b = _Builder(MAX_CHECK)
    ranked = [m for m in by_importance(cast) if m.in_frame]
    for m in ranked:
        b.add(m.identity, "character", f"identity: {m.identity_kind}", m.code)
    if set_checked and len(cast) <= 1:
        if set_view:
            b.add(set_view, "set_view", "camera view of the set")
        elif master:
            b.add(master, "scene_master", "scene master frame")
        else:
            b.add(location, "location", "location sheet (no scene master)")
    _coverage(b, cast, None, ())
    return b.selection


# Lint fields of the two budgets: a still-image excess blocks first frames, not the video (the
# video's own images may fit: "retagging two as pose lets it run", spec 13.3), and the reverse.
STILL_FIELD = "reference_asset_ids.still"
VIDEO_FIELD = "reference_asset_ids.video"


def budget_issues(*, style: str | None, operator: Sequence[str], tags: Mapping[str, str]) -> list[tuple[str, str, str, str]]:
    """``(code, severity, message, field)`` for the shot's own images against the still and the video
    cap, so the operator sees the problem before generating (each request refuses it too)."""
    images = [a for a in dict.fromkeys(operator) if a and a != style]
    still = len(images) + (1 if style else 0)
    video = len([a for a in images if a not in tags or operator_tag(tags, a).startswith(("character:", "prop:"))])
    issues: list[tuple[str, str, str, str]] = []
    if still > MAX_STILL:
        issues.append((EXCEED, "blocker",
                       f"Ảnh tham chiếu cho khung đầu vượt giới hạn: {still}/{MAX_STILL} (kể cả ảnh style); "
                       "bỏ bớt ảnh của shot.", STILL_FIELD))
    elif still == MAX_STILL and images:
        issues.append((FILL, "warning",
                       "Ảnh tham chiếu cho khung đầu dùng hết giới hạn: nhân vật không có ảnh trong đó chỉ được mô tả bằng chữ.",
                       STILL_FIELD))
    if video > MAX_VIDEO:
        issues.append((EXCEED, "blocker",
                       f"Ảnh tham chiếu cho video vượt giới hạn: {video}/{MAX_VIDEO}; bỏ bớt ảnh hoặc gắn vai trò "
                       "pose/layout (chỉ dùng cho ảnh tĩnh).", VIDEO_FIELD))
    elif video == MAX_VIDEO:
        issues.append((FILL, "warning",
                       "Ảnh tham chiếu cho video dùng hết giới hạn: nhân vật không có ảnh trong đó chỉ được mô tả bằng chữ.",
                       VIDEO_FIELD))
    return issues
