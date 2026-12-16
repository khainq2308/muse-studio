"""Editing a shot's first frame with one sentence (muse.ai has no inpainting: the gateway rejects
masks). The current frame goes back as the first reference with an instruction to redraw it
unchanged except for the requested change; an optional region is shown on a copy of the frame
with a red box, sent as the second reference. Pure functions: no I/O beyond the image bytes."""
from __future__ import annotations

import io
from dataclasses import dataclass

from PIL import Image, ImageDraw

MAX_INSTRUCTION_CHARS = 600
# The box must stand out on anime frames of any palette and survive the model's downscale.
_BOX_COLOUR = (255, 32, 32)


@dataclass(frozen=True)
class Region:
    """A rectangle on the frame, each value a share of the width or height (0–1)."""

    x: float
    y: float
    w: float
    h: float

    def clamped(self) -> Region:
        x = min(max(self.x, 0.0), 1.0)
        y = min(max(self.y, 0.0), 1.0)
        return Region(x, y, min(max(self.w, 0.0), 1.0 - x), min(max(self.h, 0.0), 1.0 - y))


def first_frame_edit_prompt(instruction: str, *, marked: bool) -> str:
    """The prompt of an edit: keep Image 1 as it is and change only what the operator asked."""
    change = " ".join(instruction.split())
    lines = [
        "Image 1 is the current first frame of this shot. Redraw Image 1 as the same picture: the same "
        "composition, camera angle and framing, the same characters with the same faces, hair, outfits, "
        "poses and positions, the same room, props, lighting, colours and drawing style.",
        f"Change only this: {change}.",
    ]
    if marked:
        lines.append(
            "Image 2 is the same frame with a red box drawn around the only area to change. Leave everything "
            "outside the box as it is in Image 1. The result must not contain the red box or any other marking."
        )
    lines.append("Do not add text, captions, borders or watermarks. Keep the aspect ratio of Image 1.")
    return "\n".join(lines)


def mark_region(image_bytes: bytes, region: Region) -> bytes:
    """A PNG copy of the frame with a red box around ``region``."""
    with Image.open(io.BytesIO(image_bytes)) as source:
        frame = source.convert("RGB")
    width, height = frame.size
    box = region.clamped()
    left, top = round(box.x * width), round(box.y * height)
    right, bottom = round((box.x + box.w) * width), round((box.y + box.h) * height)
    if right - left < 2 or bottom - top < 2:
        raise ValueError("The region is too small to mark.")
    stroke = max(3, round(min(width, height) * 0.008))
    ImageDraw.Draw(frame).rectangle((left, top, right - 1, bottom - 1), outline=_BOX_COLOUR, width=stroke)
    out = io.BytesIO()
    frame.save(out, format="PNG")
    return out.getvalue()
