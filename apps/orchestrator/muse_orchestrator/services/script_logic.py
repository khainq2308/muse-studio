"""Story-logic review of a whole script by the chat model, before anything is generated.

The fixed rules (``services/shot_logic.py``, the lints) catch the faults they were written for. The
2026-12 runs kept finding others: rain under a roof the lighting called "wet", a ticket that had to be
found under a bench in a shot that continues one where it was nowhere, a door the set never had, an
umbrella that moved between cuts, a clock that read another time. A reader who knows the whole script
sees those. This module turns the project into a compact text, asks for the faults as JSON and checks
the answer; ``application/script_logic_service.py`` runs it. It only recommends.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from typing import Any

CATEGORIES = (
    "weather", "set", "entrance", "presence", "prop", "character_state", "time", "causality", "continuity",
    "editing", "dialogue", "other",
)
SEVERITIES = ("blocker", "warning", "info")
# Shots per chat turn: a whole film in one prompt dilutes the answer; a scene alone loses the cut before it.
MAX_SHOTS_PER_CHUNK = 12
_JSON = re.compile(r"\{.*\}", re.DOTALL)

REVIEW_INSTRUCTIONS = """You review a film script for an AI video pipeline before any image or video is generated.
Each shot becomes one short generated clip, drawn from its opening frame. A shot marked "continues #N
without a cut" starts from the real last frame of shot #N, so whatever that frame does not show cannot
be there at its start. Models follow the words literally and invent whatever the script leaves open.

Find faults of story logic, the things a careful continuity supervisor would flag:
- weather: rain or snow where a roof, awning or room keeps it off; a lighting note that contradicts it.
- set: a door, window, stairs or other element a shot uses that the set layout does not have, or puts on
  another side; a place that changes between shots of one scene.
- entrance: someone who appears or leaves without a stated way in or out; someone in an opening frame
  who only arrives later in the shot.
- presence: each shot is drawn only with the characters it lists. A character who is in the scene at a
  fixed place (behind a counter, in a chair) and does not leave must be listed in every shot whose
  framing shows that place, or the place comes out empty; and a character first seen sitting somewhere
  that an earlier shot of the scene showed empty appears from nowhere. Name the shot to fix and who to
  add (or the framing that keeps the place out of view).
- prop: an object that appears without being set up, vanishes, doubles, changes hands with no shown
  handoff, or is found somewhere earlier shots never put it.
- character_state: clothes, items held or worn, wet or dry, sitting or standing, that do not carry from
  one shot to the next.
- time: clocks, times on props, day or night that contradict each other.
- causality: a payoff already shown in the opening frame, an action before its cause.
- continuity: a shot that continues the previous one but changes size, angle or place in a way a
  continuous take cannot.
- editing: two consecutive cuts on the same subjects with the same shot size and angle (a jump cut:
  change the size or angle of one); a cut that skips an action the next opening depends on (one shot
  ends as he turns to the shelf, the next opens with the book already in his hands); a character's
  pose or place that jumps between the end of one shot and the opening of the next with no action.
- dialogue: lines that cannot fit the shot's duration, a speaker who is not in the shot.
- other: anything else a viewer would find illogical.

Report only real faults, each tied to one shot by its number. For each, say what is wrong and give a
concrete fix written as script text the operator can paste (the field and the new wording). Do not report
style preferences or the absence of optional details.

Inside problem and fix never use double quotes: quote script text with single quotes.
Reply with JSON only:
{"issues": [{"shot": 4, "category": "entrance", "severity": "warning", "problem": "...", "fix": "..."}]}
Use severity "blocker" only when the generated clip would certainly contradict the script, "warning" for a
likely fault, "info" for a risk. Write problem and fix in {language}."""


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split())


def _definitions(entries: Sequence[Any]) -> list[str]:
    lines: list[str] = []
    for kind, label in (("location", "SET"), ("character", "CHARACTER"), ("prop", "PROP")):
        for entry in entries:
            if entry.entry_type != kind:
                continue
            attrs = entry.mutable_attributes if isinstance(entry.mutable_attributes, dict) else {}
            extra = "; ".join(f"{k}: {_clean(v)}" for k, v in attrs.items()
                              if k in ("lighting_rule", "time_of_day", "current_outfit", "space") and _clean(v))
            lines.append(f"{label} {entry.code_name} ({_clean(entry.display_name)}): {_clean(entry.immutable_traits)}"
                         + (f" | {extra}" if extra else ""))
    return lines


def _dialogue(shot: Any) -> str:
    parts = []
    for line in shot.dialogue_lines or []:
        if isinstance(line, Mapping):
            parts.append(f"{line.get('at', 0)}s {line.get('speaker', '')}: \"{_clean(line.get('text'))}\"")
    return "; ".join(parts) or _clean(getattr(shot, "dialogue", ""))


def shot_block(shot: Any, number: int, scene_number: int, previous_number: int | None) -> str:
    """One shot as the review reads it; ``number`` is the shot's place in the film (1-based)."""
    chained = shot.continuity_mode == "frame_chain" and previous_number is not None
    link = f"continues #{previous_number} without a cut" if chained else "cut"
    fields = [
        ("Cast", ", ".join(shot.subject_codes or []) or "none"),
        ("Props", ", ".join(shot.prop_codes or []) or "none"),
        ("Camera", ", ".join(v for v in (shot.shot_size, shot.camera_angle, shot.camera_motion) if v)),
        ("Composition", shot.composition),
        ("Opening frame", shot.action_start or getattr(shot, "first_frame_prompt", "")),
        ("Action", shot.action),
        ("Closing frame", shot.action_end),
        ("Screen direction", shot.screen_direction),
        ("Continuity facts", shot.continuity_state or shot.continuity_notes),
        ("Lighting", shot.lighting),
        ("Dialogue", _dialogue(shot)),
        ("Sound", shot.audio_notes),
    ]
    lines = [f"SHOT #{number} \"{_clean(shot.title)}\" (scene {scene_number}, {float(shot.duration_seconds or 0):g} s, {link})"]
    lines += [f"  {label}: {_clean(value)}" for label, value in fields if _clean(value)]
    return "\n".join(lines)


def scene_line(scene: Any, number: int) -> str:
    state = ", ".join(v for v in (_clean(scene.time_of_day), _clean(scene.lighting_mood)) if v)
    return (f"SCENE {number}: {_clean(scene.title)} | set {scene.location_code}" + (f" | {state}" if state else "")
            + (f"\n  Summary: {_clean(scene.summary)}" if _clean(scene.summary) else ""))


def numbered_shots(scenes: Sequence[Any], shots: Sequence[Any]) -> list[tuple[int, int, Any]]:
    """``(film number, scene number, shot)`` in film order."""
    order = {scene.id: n for n, scene in enumerate(sorted(scenes, key=lambda s: s.scene_index), start=1)}
    ordered = sorted(shots, key=lambda s: (order.get(s.scene_id, 0), s.sequence_index))
    return [(n, order.get(s.scene_id, 0), s) for n, s in enumerate(ordered, start=1)]


def script_digest(scenes: Sequence[Any], shots: Sequence[Any], entries: Sequence[Any]) -> tuple[list[str], list[str]]:
    """The definitions and the shot blocks (each with its scene heading when a scene starts)."""
    by_scene = {scene.id: scene for scene in scenes}
    numbered = numbered_shots(scenes, shots)
    number_of = {shot.id: n for n, _scene, shot in numbered}
    blocks: list[str] = []
    last_scene = None
    for n, scene_number, shot in numbered:
        heading = ""
        if shot.scene_id != last_scene and shot.scene_id in by_scene:
            heading = scene_line(by_scene[shot.scene_id], scene_number) + "\n"
            last_scene = shot.scene_id
        previous = number_of.get(shot.previous_shot_id) if shot.previous_shot_id else (n - 1 if n > 1 else None)
        blocks.append(heading + shot_block(shot, n, scene_number, previous))
    return _definitions(entries), blocks


def script_hash(definitions: Sequence[str], blocks: Sequence[str]) -> str:
    """What the review read; a different hash means the script changed since."""
    return hashlib.sha256(json.dumps([list(definitions), list(blocks)]).encode()).hexdigest()


def chunks(blocks: Sequence[str], size: int = MAX_SHOTS_PER_CHUNK) -> list[tuple[list[str], str]]:
    """``(shot blocks to review, the shot before them for context)``."""
    out: list[tuple[list[str], str]] = []
    for start in range(0, len(blocks), size):
        out.append((list(blocks[start:start + size]), blocks[start - 1] if start else ""))
    return out


def review_prompt(definitions: Sequence[str], blocks: Sequence[str], context: str, language: str) -> str:
    parts = [REVIEW_INSTRUCTIONS.replace("{language}", language), "", "DEFINITIONS", *definitions, ""]
    if context:
        parts += ["THE SHOT BEFORE (context only, do not review it)", context, ""]
    parts += ["SHOTS TO REVIEW", *blocks]
    return "\n".join(parts)


_LENIENT_ITEM = re.compile(
    r'\{\s*"shot"\s*:\s*"?#?(?P<shot>\d+)"?\s*,\s*"category"\s*:\s*"(?P<category>[^"]*)"\s*,\s*'
    r'"severity"\s*:\s*"(?P<severity>[^"]*)"\s*,\s*"problem"\s*:\s*"(?P<problem>.*?)"\s*,\s*'
    r'"fix"\s*:\s*"(?P<fix>.*?)"\s*\}(?=\s*[,\]])',
    re.DOTALL,
)


def _lenient_items(text: str) -> list[dict[str, Any]]:
    """Issue objects read field by field, for a reply whose values hold unescaped double quotes."""
    return [
        {"shot": m.group("shot"), "category": m.group("category"), "severity": m.group("severity"),
         "problem": m.group("problem").replace('\\"', '"'), "fix": m.group("fix").replace('\\"', '"')}
        for m in _LENIENT_ITEM.finditer(text)
    ]


def parse_review(reply: str, numbers: Mapping[int, str]) -> list[dict[str, Any]]:
    """The issues of one reply; ValueError when it has no usable JSON. ``numbers`` maps the film number
    of each reviewed shot to its id; an issue about another shot is dropped (it belongs to another
    chunk or does not exist)."""
    match = _JSON.search(reply or "")
    if match is None:
        raise ValueError("the reply has no JSON object")
    try:
        data = json.loads(match.group(0))
    except json.JSONDecodeError as exc:
        # Script text quoted inside a value ("fix": "write "21:44" instead") breaks the JSON; the
        # first live run did it twice. Read the issue objects field by field instead.
        items = _lenient_items(match.group(0))
        if not items:
            raise ValueError(f"the reply is not valid JSON: {exc.msg}") from exc
        data = {"issues": items}
    if not isinstance(data, dict) or not isinstance(data.get("issues"), list):
        raise ValueError("the reply has no issues list")
    issues: list[dict[str, Any]] = []
    for item in data["issues"]:
        if not isinstance(item, dict):
            continue
        try:
            number = int(str(item.get("shot")).lstrip("#"))
        except ValueError:
            continue
        problem, fix = _clean(item.get("problem"))[:600], _clean(item.get("fix"))[:600]
        if number not in numbers or not problem:
            continue
        category = item.get("category") if item.get("category") in CATEGORIES else "other"
        severity = item.get("severity") if item.get("severity") in SEVERITIES else "warning"
        issues.append({"shot_number": number, "shot_id": numbers[number], "category": category,
                       "severity": severity, "problem": problem, "fix": fix})
    return issues
