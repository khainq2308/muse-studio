"""Crop a generated still to the project's aspect ratio.

muse.ai ignores the requested aspect ratio for stills (3:2 and 1:1 frames for a 16:9 request), and
the video then follows the frame, so a 16:9 film gets 3:2 clips (evidence:
docs/evidence/muse2api/2026-10-29-conan-v3-pilot.md). First frames are therefore cropped before
they are stored.
"""
from __future__ import annotations

import hashlib
import os
from dataclasses import dataclass

from PIL import Image

# Below this relative difference the frame is left alone.
ASPECT_TOLERANCE = 0.01
# Share of the extra height cut from the top when a frame is too tall: faces sit in the upper part
# of a shot, so more is cut from the bottom.
TOP_SHARE = 0.35


@dataclass(frozen=True)
class CroppedImage:
    local_path: str
    mime_type: str
    size_bytes: int
    sha256: str
    width: int
    height: int


def parse_aspect_ratio(value: str) -> float | None:
    """``"16:9"`` -> 1.777…; None for anything that is not two positive numbers."""
    try:
        width, height = (float(part) for part in value.split(":"))
    except (AttributeError, ValueError):
        return None
    return width / height if width > 0 and height > 0 else None


def crop_box(width: int, height: int, target: float) -> tuple[int, int, int, int] | None:
    """The (left, top, right, bottom) box of the largest ``target``-shaped crop, or None if it fits."""
    current = width / height
    if abs(current - target) / target <= ASPECT_TOLERANCE:
        return None
    if current > target:
        new_width = round(height * target)
        if new_width >= width:
            return None
        left = (width - new_width) // 2
        return left, 0, left + new_width, height
    new_height = round(width / target)
    if new_height >= height:
        return None
    top = round((height - new_height) * TOP_SHARE)
    return 0, top, width, top + new_height


def crop_to_aspect(path: str, aspect_ratio: str) -> CroppedImage | None:
    """Write a PNG next to ``path`` cropped to ``aspect_ratio``; None when no crop is needed.

    Blocking (Pillow); call it in a worker thread. The source file is left in place.
    """
    target = parse_aspect_ratio(aspect_ratio)
    if target is None:
        return None
    with Image.open(path) as image:
        box = crop_box(image.width, image.height, target)
        if box is None:
            return None
        cropped = image.crop(box)
        if cropped.mode not in ("RGB", "RGBA"):
            cropped = cropped.convert("RGB")
        output = f"{os.path.splitext(path)[0]}_{cropped.width}x{cropped.height}.png"
        cropped.save(output, format="PNG")
    with open(output, "rb") as stream:
        data = stream.read()
    return CroppedImage(
        local_path=output,
        mime_type="image/png",
        size_bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        width=cropped.width,
        height=cropped.height,
    )
