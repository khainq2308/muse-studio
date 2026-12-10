"""Check of frames sampled inside a take against the cast's reference images.

Drift inside a clip was the most visible fault of the 2026-12 runs: a woman turned into a man halfway
through, hair changed colour and shape, a lantern vanished, invented writing appeared
(docs/evidence/muse2api/2026-12-05-post-fix-real-flow.md, 2026-12-10-motion-prompt-v4-real-flow.md).
The seam check only sees frame 0 and the first-frame check only the still.

Each sample is one vision chat turn: the frame, then one reference image per cast member. The model
says per character whether they are in the frame, whether they match their reference and how they
differ, how many other people it sees and what writing it can read. The code decides: a sample needs
review when a character in it does not match, someone unexpected is there, or writing appears that the
shot does not name. The take's verdict is its worst sample (universal-video-skills, MSVBench). Like
every check here it recommends; it never rejects a take.

Pure functions; ``application/clip_check_service.py`` runs them.
"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from typing import Any

# Where the frames are taken, as fractions of the clip: frame 0 is the first frame (already checked),
# so the samples look at the middle and the end, where drift shows.
SAMPLE_FRACTIONS = (0.1, 0.5, 0.9)
METHOD = "reference"
_JSON = re.compile(r"\{.*\}", re.DOTALL)
# Clock-face numerals ("10, 11, 12") and lists of them are not invented writing.
_CLOCK_NUMERAL = re.compile(r"(?:1[0-2]|[1-9])(?:[\s,]+(?:1[0-2]|[1-9]))*")
# A time the shot names ("21:47") may come back as "21.47" or "21 47".
_TIME = re.compile(r"\b(\d{1,2})[:.h ](\d{2})\b")


def allowed_writing(*texts: str) -> list[str]:
    """Writing a shot names: quoted text and clock times in its props, action and composition."""
    found: list[str] = []
    for text in texts:
        found += [m.group(0).strip('"“”「」') for m in re.finditer(r'"[^"]+"|“[^”]+”|「[^」]+」', text or "")]
        found += [f"{int(h)}:{m}" for h, m in _TIME.findall(text or "")]
    return list(dict.fromkeys(w for w in found if w))


def _allowed(text: str, allowed: Sequence[str]) -> bool:
    """The reported writing is one the shot names, read with another separator."""
    times = {f"{int(h)}:{m}" for h, m in _TIME.findall(text)}
    rest = _TIME.sub("", text).strip(" ,.;:")
    return any(w == text or w in times for w in allowed) and (not rest or rest in allowed)


def _differences(value: Any) -> list[dict[str, Any]]:
    """Differences as ``{"text", "major"}``; a bare string counts as major (older reply shape)."""
    out: list[dict[str, Any]] = []
    for item in value or []:
        if isinstance(item, str) and _clean(item):
            out.append({"text": _clean(item), "major": True})
        elif isinstance(item, dict) and _clean(item.get("text")):
            out.append({"text": _clean(item.get("text")), "major": item.get("major") is True})
    return out[:8]


def sample_times(duration: float) -> list[float]:
    """The sample times of a clip of ``duration`` seconds, rounded to milliseconds."""
    if duration <= 0:
        return []
    return [round(duration * f, 3) for f in SAMPLE_FRACTIONS]


def _clean(value: Any) -> str:
    return " ".join(str(value or "").split()).strip(" .;")


def sample_prompt(
    time: float, cast: Sequence[tuple[str, str, str]], references: Sequence[str], allowed_writing: Sequence[str],
) -> str:
    """The instruction for one sampled frame.

    ``cast``: ``(code, display name, short look)`` per cast member; ``references``: the label of each
    reference image, in the order the images follow the frame.
    """
    lines = [
        f"Image 1 is one frame, taken {time:.1f} s into a generated anime video clip.",
    ]
    for index, label in enumerate(references, start=2):
        lines.append(f"Image {index} is the reference image of {label}.")
    lines.append("The characters this shot is about:")
    for code, name, look in cast:
        lines.append(f"- {code}: {name}" + (f" ({look})" if look else ""))
    writing = ", ".join(f'"{w}"' for w in allowed_writing) if allowed_writing else "none"
    lines += [
        "Judge only what Image 1 shows. For each character above:",
        "- present: is this character visible in Image 1 (true/false)?",
        "- matches_reference: when present, do the face, hair colour, hairstyle, glasses, apparent sex and age "
        "and the outfit match that character's reference image (true/false)? Use null when the character is "
        "too small, turned away or hidden to tell, or has no reference image.",
        "- differences: each visible difference from the reference as {\"text\": short phrase, \"major\": "
        "true/false}. Major: another sex or age group, another hair colour or hairstyle, glasses added, "
        "removed or of another shape, another garment or garment colour. Minor: anything small, hard to see "
        "at this size, or a matter of proportions or drawing.",
        "Then report other_people: how many people in Image 1 are none of these characters.",
        f"And invented_text: writing in Image 1 other than {writing}: words, times or numbers on signs, papers, "
        "tickets and screens, and garbled pseudo-writing, copied as you see it. Ignore the numerals around an "
        "analog clock face. An empty list when there is none.",
        'Reply with JSON only: {"characters": [{"code": "...", "present": true, "matches_reference": true, '
        '"differences": [{"text": "...", "major": false}]}], "other_people": 0, "invented_text": []}',
    ]
    return "\n".join(lines)


def parse_sample(
    reply: str, codes: Sequence[str], names: Mapping[str, str], time: float, allowed: Sequence[str] = (),
) -> dict[str, Any]:
    """The verdict of one sample from the model's reply; ValueError when the reply has no usable JSON."""
    match = _JSON.search(reply or "")
    if match is None:
        raise ValueError("the reply has no JSON object")
    try:
        data = json.loads(match.group(0))
    except json.JSONDecodeError as exc:
        raise ValueError(f"the reply is not valid JSON: {exc.msg}") from exc
    if not isinstance(data, dict) or not isinstance(data.get("characters"), list):
        raise ValueError("the reply has no characters list")
    by_code = {str(c.get("code")): c for c in data["characters"] if isinstance(c, dict)}
    characters: list[dict[str, Any]] = []
    issues: list[str] = []
    for code in codes:
        item = by_code.get(code, {})
        present = item.get("present") is True
        matches = item.get("matches_reference")
        matches = matches if isinstance(matches, bool) else None
        differences = _differences(item.get("differences"))
        major = [d["text"] for d in differences if d["major"]]
        characters.append({"code": code, "present": present, "matches_reference": matches if present else None,
                           "differences": differences if present else []})
        # Only a major difference counts: small or hidden details were flagged on every frame of the
        # first live run (2026-12-10), which made every take "review".
        if present and matches is False and major:
            issues.append(f"{time:.1f}s: {names.get(code, code)} khác ảnh tham chiếu ({'; '.join(major)})")
    other = data.get("other_people")
    other_people = other if isinstance(other, int) and not isinstance(other, bool) and other >= 0 else 0
    if other_people:
        issues.append(f"{time:.1f}s: có {other_people} người không thuộc shot")
    invented = [t for t in (_clean(t) for t in data.get("invented_text") or [] if isinstance(t, str))
                if t and not _CLOCK_NUMERAL.fullmatch(t) and not _allowed(t, allowed)][:6]
    if invented:
        issues.append(f"{time:.1f}s: chữ không có trong kịch bản: {', '.join(invented)}")
    return {"time": time, "verdict": "review" if issues else "pass", "characters": characters,
            "other_people": other_people, "invented_text": invented, "issues": issues}


def take_verdict(samples: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """The take's verdict is its worst sample; ``worst_time`` is the sample with the most issues."""
    issues = [issue for s in samples for issue in s.get("issues", [])]
    worst = max(samples, key=lambda s: len(s.get("issues", [])), default=None)
    return {
        "verdict": "review" if issues else "pass",
        "issues": issues,
        "worst_time": worst["time"] if worst is not None and worst.get("issues") else None,
    }
