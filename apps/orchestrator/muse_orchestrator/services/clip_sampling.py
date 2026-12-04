"""Deterministic samples of one take for the intra-clip check (docs/CHARACTER_DNA_SPEC.md 9.6; 1D pilot).

Candidates in priority order, the first ``cap`` (default 6) checked, ties broken by time:

1. frame 0 and the last frame;
2. the middle frame;
3. the midpoint of each beat that names a key prop or a signature prop;
4. the midpoint of each beat that names a turn or a pose change;
5. the midpoint of each beat that names a character entering or leaving, or a hand-off;
6. the midpoints of the remaining beats.

Beats are the action's timed parts (``0–2s …; 2–4s …``), read at check time (D23). Candidates left
over make the coverage ``partial`` and are listed: a partial check never reports the clip as fully
checked. Pure.
"""
from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

DEFAULT_CAP = 6
# Two candidates closer than this are one sample.
_SAME_TIME = 0.1
_BEAT = re.compile(r"(\d{1,3}(?:\.\d{1,2})?)\s*[–—-]\s*(\d{1,3}(?:\.\d{1,2})?)\s*s\b")
_POSE = re.compile(
    r"\b(?:turn(?:s|ed|ing)?|rais(?:e|es|ed|ing)|kneel(?:s|ed|ing)?|knelt|sit(?:s|ting)?|sat|stand(?:s|ing)?|stood|"
    r"fall(?:s|ing)?|fell|crouch(?:es|ed|ing)?|lean(?:s|ed|ing)?|spin(?:s|ning)?|bow(?:s|ed|ing)?)\b"
    r"|quay|giơ|quỳ|ngồi|đứng|ngã|cúi", re.I)
_ENTRANCE = re.compile(
    r"\b(?:enter(?:s|ed|ing)?|leav(?:e|es|ing)|left the|exit(?:s|ed|ing)?|walks? (?:in|out|away|off)|comes? in|"
    r"steps? (?:in|out)|hands? (?:it|the|him|her|over)|gives?|pass(?:es)? (?:it|the)|hand[- ]?off)\b"
    r"|bước vào|đi vào|rời|đi ra|đưa cho|trao", re.I)
REASONS = ("first_frame", "last_frame", "middle", "prop", "pose", "entrance", "beat")


@dataclass(frozen=True)
class Beat:
    start: float
    end: float
    text: str

    @property
    def middle(self) -> float:
        return round((self.start + self.end) / 2, 2)

    def label(self) -> str:
        return f"{self.start:g}–{self.end:g}s"


@dataclass(frozen=True)
class Sample:
    time: float
    reason: str
    beat: Beat | None = None


@dataclass
class ClipSampling:
    samples: list[Sample]
    coverage: str                                   # full | partial
    not_sampled: list[Beat] = field(default_factory=list)

    def record(self) -> dict[str, Any]:
        return {
            "samples": [{"time": s.time, "reason": s.reason, "beat": s.beat.label() if s.beat else None}
                        for s in self.samples],
            "coverage": self.coverage,
            "not_sampled": [f"{b.label()} {b.text}".strip() for b in self.not_sampled],
        }


def parse_beats(action: str) -> list[Beat]:
    """The timed beats of an action, each with the text up to the next timing."""
    matches = list(_BEAT.finditer(action or ""))
    beats = []
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(action)
        text = " ".join(action[match.end():end].split()).strip(" ;:,.")
        start, stop = float(match.group(1)), float(match.group(2))
        if stop > start:
            beats.append(Beat(start, stop, text))
    return beats


def _names(text: str, words: Iterable[str]) -> bool:
    low = text.casefold()
    return any(re.search(rf"\b{re.escape(w.casefold())}s?\b", low) for w in words if w.strip())


def beat_at(beats: Sequence[Beat], time: float) -> Beat | None:
    return next((b for b in beats if b.start <= time < b.end), beats[-1] if beats and time >= beats[-1].end else None)


def sample_plan(duration: float, beats: Sequence[Beat], prop_words: Iterable[str], cap: int = DEFAULT_CAP) -> ClipSampling:
    """The samples to check; ``prop_words`` name the shot's key props and the cast's signature props."""
    words = [w for w in prop_words if w.strip()]
    last = max(0.0, round(duration, 2))
    candidates: list[tuple[int, float, str, Beat | None]] = [
        (0, 0.0, "first_frame", None), (0, last, "last_frame", None), (1, round(duration / 2, 2), "middle", None),
    ]
    for beat in beats:
        if _names(beat.text, words):
            rank, reason = 2, "prop"
        elif _POSE.search(beat.text):
            rank, reason = 3, "pose"
        elif _ENTRANCE.search(beat.text):
            rank, reason = 4, "entrance"
        else:
            rank, reason = 5, "beat"
        candidates.append((rank, min(beat.middle, last), reason, beat))
    candidates.sort(key=lambda c: (c[0], c[1]))
    chosen: list[Sample] = []
    left: list[Beat] = []
    for _rank, time, reason, beat in candidates:
        if any(abs(s.time - time) < _SAME_TIME for s in chosen):
            continue  # the same moment is already sampled
        if len(chosen) < cap:
            chosen.append(Sample(time, reason, beat or beat_at(beats, time)))
        elif beat is not None:
            left.append(beat)
    chosen.sort(key=lambda s: s.time)
    left.sort(key=lambda b: b.start)
    return ClipSampling(chosen, "partial" if left else "full", left)


def drift(results: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Rules that pass on one sample and fail on a later one (9.6): ``{character, rule_id, passed_at,
    failed_at}``. A rule that becomes not_visible or not_applicable is a legitimate change."""
    by_rule: dict[tuple[str, str], list[Mapping[str, Any]]] = {}
    for item in sorted(results, key=lambda r: float(r.get("timestamp_s") or 0.0)):
        by_rule.setdefault((str(item.get("character")), str(item.get("rule_id"))), []).append(item)
    out = []
    for (character, rule_id), items in by_rule.items():
        passed = next((i for i in items if i.get("status") == "pass"), None)
        if passed is None:
            continue
        failed = next((i for i in items if i.get("status") == "fail"
                       and float(i.get("timestamp_s") or 0) > float(passed.get("timestamp_s") or 0)), None)
        if failed is not None:
            out.append({"character": character, "rule_id": rule_id,
                        "passed_at": passed.get("timestamp_s"), "failed_at": failed.get("timestamp_s")})
    return out
