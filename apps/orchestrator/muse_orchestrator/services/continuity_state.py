"""Continuity state that holds across the shots of a scene until a shot changes it.

A shot's ``continuity_state`` lists facts as ``subject: state; subject: state`` (MuseFlow v2
"Liên tục"), e.g. ``KENJI: coil of fishing line in his vest pocket; library door: broken open``.
Within one scene each shot inherits the facts of the shots before it; a fact about the same subject
replaces the earlier one, and ``subject: -`` removes it. The effective state is written into the
first-frame and full prompts so a broken door stays broken and a held prop does not vanish.
"""
from __future__ import annotations

from collections.abc import Iterable
from typing import Any

_CLEARED = {"-", "—", "–", "none", "không"}


def parse_state(text: str) -> list[tuple[str, str]]:
    """``"A: x; B: y"`` -> ``[("A", "x"), ("B", "y")]``; a part without a subject keys on itself."""
    facts: list[tuple[str, str]] = []
    for part in (text or "").split(";"):
        part = part.strip()
        if not part:
            continue
        subject, sep, state = part.partition(":")
        if sep and subject.strip() and state.strip():
            facts.append((subject.strip(), state.strip()))
        else:
            facts.append((part, ""))
    return facts


def _key(subject: str) -> str:
    return " ".join(subject.casefold().split())


def carry_forward(states: Iterable[str]) -> list[str]:
    """The effective state of each shot of a scene, given the shots' own states in order."""
    current: dict[str, tuple[str, str]] = {}
    effective: list[str] = []
    for text in states:
        for subject, state in parse_state(text):
            if state.casefold() in _CLEARED:
                current.pop(_key(subject), None)
            else:
                current[_key(subject)] = (subject, state)
        effective.append("; ".join(f"{s}: {v}" if v else s for s, v in current.values()))
    return effective


async def scene_carried(repository: Any, shot: Any, *, at_opening: bool = False) -> tuple[str, str]:
    """``(continuity state, screen direction)`` in effect in ``shot``, carried through its scene.

    ``at_opening``: the state as the shot opens, without the shot's own change. "MINH: holding the key"
    on the shot where he picks it up drew the key already in his hand in its first frame (2026-12-11).
    """
    shots = await repository.list_project_shots(shot.project_id) or []
    scene = sorted(
        (s for s in shots if s.scene_id == shot.scene_id and s.sequence_index <= shot.sequence_index),
        key=lambda s: s.sequence_index,
    )
    if not scene:
        return "", ""
    states = carry_forward(s.continuity_state or "" for s in scene)
    if at_opening:
        states = ["", *states][:-1]
    return (
        states[-1],
        carry_forward(getattr(s, "screen_direction", "") or "" for s in scene)[-1],
    )


async def scene_neighbours(repository: Any, shot: Any) -> tuple[str, str | None]:
    """``(how the previous shot of the scene ended, the master frame asset id for its set)``.

    The master frame is the first frame of the scene's master shot; a scene without one uses the
    earliest master of another scene at the same location, so a room the episode returns to
    (the library of twelve scenes) is drawn the same way every time. Never ``shot``'s own frame.
    """
    shots = await repository.list_project_shots(shot.project_id) or []
    scene = [s for s in shots if s.scene_id == shot.scene_id]
    before = [s for s in scene if s.sequence_index < shot.sequence_index]
    previous = max(before, key=lambda s: s.sequence_index) if before else None
    masters = sorted(
        (s for s in shots
         if getattr(s, "is_scene_master", False) and s.id != shot.id and s.first_frame_asset_id
         and (s.scene_id == shot.scene_id or (shot.location_code and s.location_code == shot.location_code))),
        key=lambda s: (s.scene_id != shot.scene_id, s.sequence_index),
    )
    return (previous.action_end or "") if previous is not None else "", (
        masters[0].first_frame_asset_id if masters else None
    )
