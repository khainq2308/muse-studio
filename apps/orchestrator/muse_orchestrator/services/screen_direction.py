"""Screen direction: each character's screen side and where they look or move, held across cuts.

A shot's ``screen_direction`` (MuseFlow v2 "Hướng") reads ``subject: side, facing; …``, e.g.
``CONAN: screen-right, looks screen-left at KENJI; KENJI: screen-left, walks screen-right``. It is
carried within a scene like the continuity state (``services/continuity_state.carry_forward``):
a character keeps their side and facing until a shot changes them. Flipped sides and mirrored
eyelines between cuts were the most frequent failure of the pipeline runs, so the direction is
written into every prompt, linted between consecutive shots and checked on the first frame.
"""
from __future__ import annotations

import re
from collections.abc import Mapping, Sequence

from muse_orchestrator.services.continuity_state import parse_state

SIDES = ("left", "center", "right")
FACINGS = ("left", "right", "camera", "away")

_LEFT = r"(?:screen[- ]?left|frame[- ]?left|left|bên trái)"
_RIGHT = r"(?:screen[- ]?right|frame[- ]?right|right|bên phải)"
_CENTER = r"(?:screen[- ]?cent(?:er|re)|cent(?:er|re)|middle|chính giữa|giữa)"
_SIDE_RE = re.compile(rf"(?<![\w-])(?:(?P<left>{_LEFT})|(?P<right>{_RIGHT})|(?P<center>{_CENTER}))(?![\w-])", re.I)
# After a verb ("nhìn sang phải") a bare "trái"/"phải" is a direction; alone, "phải" also means "must".
_LEFT_TO = rf"(?:{_LEFT}|trái)"
_RIGHT_TO = rf"(?:{_RIGHT}|phải)"
_TURN = r"(?:looks?|looking|faces?|facing|gazes?|gazing|turns?|turned|walks?|walking|moves?|moving|runs?|running|" \
    r"steps?|crosses|crossing|heads?|nhìn|hướng về|quay về|quay sang|đi|chạy|bước)"
_FACING_RE = re.compile(
    rf"{_TURN}\s+(?:(?:toward|towards|to|at|into|sang|về|ra)\s+)?(?:the\s+)?"
    rf"(?:(?P<left>{_LEFT_TO})|(?P<right>{_RIGHT_TO})|(?P<camera>camera|the lens|viewer|ống kính|máy quay)|"
    rf"(?P<away>away|quay lưng))",
    re.I,
)
_AWAY_RE = re.compile(r"\b(?:back to (?:the )?camera|from behind)\b|quay lưng", re.I)
# Words that make a change of side intentional: the character moves across the frame.
_MOVE_RE = re.compile(
    r"\b(?:walk(?:s|ing|ed)?|move(?:s|d)?|moving|runs?|running|ran|cross(?:es|ing|ed)?|"
    r"step(?:s|ping|ped)?|enter(?:s|ing|ed)?|exit(?:s|ing|ed)?|comes?|coming|came|go(?:es|ing)?|went|"
    r"head(?:s|ing|ed)?|turns? around|turning around|leaves|leaving)\b|\bđi\b|chạy|bước|di chuyển|băng qua|"
    r"rời|ra khỏi|vào khung",
    re.I,
)
# The cut crosses the 180° line on purpose (a new axis), so a change of side is intended.
_AXIS_CROSS_RE = re.compile(r"\b(?:cross(?:es|ing)? the (?:line|axis)|new axis|reverse angle)\b|vượt trục|trục mới", re.I)
# Only a part of the character is seen (an insert of the hands): its side says little about the body.
_PARTIAL_RE = re.compile(r"\b(?:hands? only|only (?:his|her|their|the) hands?|hands? enter)|chỉ thấy tay", re.I)


def is_partial_view(text: str) -> bool:
    """Whether a composition shows only part of a character (an insert of the hands)."""
    return bool(_PARTIAL_RE.search(text or ""))


def _match_kind(match: re.Match[str] | None) -> str | None:
    if match is None:
        return None
    return next(name for name, value in match.groupdict().items() if value)


def parse_direction(text: str) -> dict[str, tuple[str, str | None, str | None]]:
    """``{subject key: (subject, side, facing)}``; side and facing are None when not stated.

    The side is the first side word of the part (``CONAN: screen-right, looks screen-left``),
    ignoring the one that belongs to the facing phrase.
    """
    result: dict[str, tuple[str, str | None, str | None]] = {}
    for subject, value in parse_state(text):
        if not value:
            continue
        facing_match = _FACING_RE.search(value)
        facing = _match_kind(facing_match)
        if facing is None and _AWAY_RE.search(value):
            facing = "away"
        position_text = value[: facing_match.start()] + value[facing_match.end():] if facing_match else value
        side = _match_kind(_SIDE_RE.search(position_text))
        result[_key(subject)] = (subject, side, facing)
    return result


def _key(subject: str) -> str:
    return " ".join(subject.casefold().split())


def _names(code: str, display_name: str) -> set[str]:
    """Keys a direction may use for a character: its code (``char_conan``, ``CONAN``) or name."""
    bare = code.casefold().removeprefix("char_")
    names = {code.casefold(), bare, bare.replace("_", " "), _key(display_name)}
    if display_name.strip():
        names.add(_key(display_name).split(" ")[0])
    return names - {""}


def subject_key_for(code: str, display_name: str, direction: Mapping[str, tuple[str, str | None, str | None]]) -> str | None:
    """The direction key that names a character, by code (``char_conan`` or ``CONAN``) or name."""
    names = _names(code, display_name)
    return next((key for key in direction if key in names), None)


def for_cast(direction: str, cast: Sequence[tuple[str, str]], characters: Sequence[tuple[str, str]]) -> str:
    """The parts of an effective direction that a shot's prompt needs.

    A direction carried from earlier shots also names characters who are not in this shot; naming
    them in the prompt invites the image model to draw them. Parts about a cast member, or about a
    subject that is no known character, are kept. ``cast`` and ``characters`` are (code, name) pairs.
    """
    in_cast = set().union(*(_names(c, n) for c, n in cast)) if cast else set()
    known = set().union(*(_names(c, n) for c, n in characters)) if characters else set()
    kept = [
        f"{subject}: {value}" if value else subject
        for subject, value in parse_state(direction)
        if _key(subject) in in_cast or _key(subject) not in known
    ]
    return "; ".join(kept)


def direction_flips(previous: str, current: str, own: str) -> list[str]:
    """Characters whose side flips between two consecutive shots of a scene without moving.

    ``previous`` and ``current`` are the effective directions of the two shots; ``own`` is what
    the current shot itself states. A flip is reported only when neither the earlier statement nor
    the new one describes the character moving or entering and leaving, crossing the axis on
    purpose ("vượt trục"), or shows only a part of them ("hands only"). Shot-reverse-shot and
    close-ups keep their sides under the 180° rule, so they are not exempt.
    """
    before = parse_direction(previous)
    after = parse_direction(current)
    own_values = {_key(s): v for s, v in parse_state(own)}
    previous_values = {_key(s): v for s, v in parse_state(previous)}
    flips: list[str] = []
    for key, (subject, side, _facing) in after.items():
        if key not in own_values or key not in before:
            continue
        old_side = before[key][1]
        if not side or not old_side or side == old_side or "center" in (side, old_side):
            continue
        texts = (own_values[key], previous_values.get(key, ""))
        if any(_MOVE_RE.search(t) or _AXIS_CROSS_RE.search(t) or _PARTIAL_RE.search(t) for t in texts):
            continue
        flips.append(f"{subject}: screen-{old_side} → screen-{side}")
    return flips

