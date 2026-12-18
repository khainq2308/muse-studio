"""Redraw a shot's first frame when its vision check did not pass (production gate, 2026-12-18).

The first-frame check named the faults of 5 of 6 frames of "Tiệm sách cũ" (a walking character drawn
standing still, the shelves on the wrong wall, a pose that did not follow the previous shot), and the
videos made from those frames kept every fault. A check that only reports is not a gate: the frame is
now drawn again with the check's own findings, up to ``settings.first_frame_redraws`` times. When the
attempts run out, the attempt with the fewest faults is kept and the shot stays in review for a person.

State lives in ``shot.first_frame_qc["redraw"]``: ``{"attempts": n, "history": [{"asset_id", "faults"}],
"closed": bool, "kept": asset_id | None}``. It is carried to the next check while it is open.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

MAX_NOTED_FAULTS = 6
MAX_FAULT_CHARS = 220

REDRAW_HEAD = (
    "A previous drawing of this opening frame was checked against the script and had these faults. "
    "Draw the frame again from the description above, keeping everything else, and without these faults:"
)


def faults(qc: Mapping[str, Any]) -> list[str]:
    """The check's findings that a redraw can act on: its issues, de-duplicated, shortest wording kept."""
    seen: set[str] = set()
    out: list[str] = []
    for item in qc.get("issues") or []:
        text = " ".join(str(item.get("text") if isinstance(item, Mapping) else item).split())
        key = text.lower()[:80]
        if text and key not in seen:
            seen.add(key)
            out.append(text[:MAX_FAULT_CHARS])
    return out


def redraw_note(found: Sequence[str]) -> str:
    """The lines appended to the first-frame prompt of a redraw."""
    lines = [f"- {f}" for f in found[:MAX_NOTED_FAULTS]]
    return "\n".join([REDRAW_HEAD, *lines])


def state(qc: Mapping[str, Any]) -> dict[str, Any]:
    raw = qc.get("redraw")
    if isinstance(raw, Mapping):
        history = [dict(h) for h in raw.get("history") or [] if isinstance(h, Mapping)]
        return {"attempts": int(raw.get("attempts") or 0), "history": history,
                "closed": bool(raw.get("closed")), "kept": raw.get("kept")}
    return {"attempts": 0, "history": [], "closed": False, "kept": None}


def decide(qc: Mapping[str, Any], max_redraws: int) -> tuple[str, dict[str, Any]]:
    """What to do after a finished check: ``("pass" | "redraw" | "keep_best" | "none", new state)``.

    ``keep_best`` names the attempt to keep in ``state["kept"]`` (the fewest faults, the latest on a
    tie). A check that failed to run (no verdict) is left alone.
    """
    current = state(qc)
    if qc.get("state") != "done" or current["closed"] or max_redraws <= 0:
        return "none", current
    verdict = qc.get("verdict")
    if verdict == "pass":
        if current["attempts"]:
            current["closed"] = True
            return "pass", current
        return "none", current
    if verdict not in ("review", "fail"):
        return "none", current
    found = faults(qc)
    current["history"].append({"asset_id": qc.get("asset_id"), "faults": len(found)})
    if current["attempts"] < max_redraws:
        current["attempts"] += 1
        return "redraw", current
    best = min(reversed(current["history"]), key=lambda h: h["faults"])
    current["closed"] = True
    current["kept"] = best["asset_id"]
    return "keep_best", current
