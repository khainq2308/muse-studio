"""A push-in or pull-out made at export instead of by the video model.

Words do not control how far muse.ai moves the camera: "slow push-in" grew a close-up's ticket about
2.5 times on one run and about 5.2 times with an explicit "short distance, one even speed" sentence on
another (docs/evidence/muse2api/2026-12-10-motion-prompt-v4-real-flow.md). A shot whose camera moves
toward or away from the subject is therefore generated with a static camera, and the export scales it
evenly over the clip. The result is deterministic and costs no generation; the price is a small loss of
sharpness from scaling up.

Frame-chained shots, upstream and downstream, keep the model's move: the seam is the raw last frame of the
upstream take, which an export-time scale would no longer match.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any, Literal

# How much tighter the frame ends (in) or starts (out); a slow TV-anime push-in.
POST_MOVE_SCALE = 1.15
MAX_POST_MOVE_SCALE = 1.5
LINT_CODE = "POST_CAMERA_MOVE"

# The whole move must be one push or pull, optionally with a speed: "push in and pan left" keeps the
# model's move, since a still camera would drop the pan.
_SPEED = r"(?: (?:very )?(?:slow|slowly|medium|fast|gentle|gently|steady|subtle))*"
_IN = re.compile(rf"^(?:slow )?(?:push(?: in)?|dolly (?:in|forward)|zoom in|tracking forward|truck in){_SPEED}$")
_OUT = re.compile(rf"^(?:slow )?(?:pull (?:out|back)|dolly (?:out|back(?:ward)?)|zoom out|tracking backward|truck out){_SPEED}$")


@dataclass(frozen=True)
class PostCameraMove:
    direction: Literal["in", "out"]
    scale: float = POST_MOVE_SCALE

    def snapshot(self) -> dict[str, Any]:
        return {"direction": self.direction, "scale": self.scale}


def move_direction(camera_motion: str) -> Literal["in", "out"] | None:
    """'in' for a move toward the subject, 'out' for one away from it, else None."""
    text = " ".join(str(camera_motion or "").lower().replace("_", " ").replace("-", " ").split())
    if _OUT.match(text):
        return "out"
    if _IN.match(text):
        return "in"
    return None


def post_camera_move(
    camera_motion: str, *, feeds_frame_chain: bool, frame_chained: bool = False
) -> PostCameraMove | None:
    """The export-time move for a shot, or None when the model should move the camera itself.

    Frame-chained shots keep the model's move both ways: a shot another shot chains from must end on
    its raw last frame, and a chained shot must open on the upstream's raw last frame (a pull-out
    made at export would start it at 1.15) and may need the move to reach a new size.
    """
    direction = move_direction(camera_motion)
    if direction is None or feeds_frame_chain or frame_chained:
        return None
    return PostCameraMove(direction)


def from_snapshot(value: Any) -> PostCameraMove | None:
    """Read a task's recorded move; anything malformed is ignored rather than trusted."""
    if not isinstance(value, dict) or value.get("direction") not in ("in", "out"):
        return None
    scale = value.get("scale")
    if isinstance(scale, bool) or not isinstance(scale, int | float):
        return None
    scale = float(scale)
    if not math.isfinite(scale) or not 1.0 < scale <= MAX_POST_MOVE_SCALE:
        return None
    return PostCameraMove(value["direction"], scale)


def scale_filter(move: PostCameraMove, duration: float, width: int, height: int) -> str:
    """Filters that scale a ``width``x``height`` frame evenly from 1 to ``scale`` (in) or back (out)
    over ``duration`` seconds and crop it to the centre. Only validated numbers enter the graph."""
    if not (math.isfinite(duration) and duration > 0):
        raise ValueError("duration must be a positive number")
    if not 1.0 < move.scale <= MAX_POST_MOVE_SCALE:
        raise ValueError("scale out of range")
    start, end = (1.0, move.scale) if move.direction == "in" else (move.scale, 1.0)
    factor = f"({start:.4f}+({end - start:.4f})*min(t,{duration:.3f})/{duration:.3f})"
    return (
        f"scale=w='2*trunc({width}*{factor}/2)':h='2*trunc({height}*{factor}/2)':eval=frame:flags=bicubic,"
        f"crop={width}:{height}:(iw-{width})/2:(ih-{height})/2"
    )
