"""First frames are cropped to the project's aspect ratio (muse.ai ignores it for stills)."""
from __future__ import annotations

import hashlib

from PIL import Image

from muse_orchestrator.services.image_framing import crop_box, crop_to_aspect, parse_aspect_ratio


def test_aspect_ratio_parsing() -> None:
    assert parse_aspect_ratio("16:9") == 16 / 9
    assert parse_aspect_ratio("9:16") == 9 / 16
    assert parse_aspect_ratio("bad") is None and parse_aspect_ratio("0:9") is None


def test_tall_frames_lose_more_from_the_bottom_and_wide_frames_lose_both_sides() -> None:
    # 3:2 from muse.ai -> 16:9: 1280 - 1080 = 200 rows removed, 70 from the top.
    assert crop_box(1920, 1280, 16 / 9) == (0, 70, 1920, 1150)
    # Square -> 16:9.
    assert crop_box(1600, 1600, 16 / 9) == (0, 245, 1600, 1145)
    # Too wide for 16:9: centered.
    assert crop_box(2400, 1000, 16 / 9) == (311, 0, 2089, 1000)
    # Already 16:9 (within 1%) or too small to crop: untouched.
    assert crop_box(1920, 1080, 16 / 9) is None
    assert crop_box(1, 1, 16 / 9) is None


def test_crop_to_aspect_writes_a_png_and_keeps_the_source(tmp_path) -> None:
    source = tmp_path / "frame.webp"
    Image.new("RGB", (1920, 1280), (10, 20, 30)).save(source, format="WEBP")
    cropped = crop_to_aspect(str(source), "16:9")
    assert cropped is not None and source.exists()
    assert (cropped.width, cropped.height, cropped.mime_type) == (1920, 1080, "image/png")
    data = open(cropped.local_path, "rb").read()
    assert data.startswith(b"\x89PNG") and cropped.sha256 == hashlib.sha256(data).hexdigest()
    with Image.open(cropped.local_path) as image:
        assert image.size == (1920, 1080)

    fits = tmp_path / "wide.png"
    Image.new("RGB", (1280, 720)).save(fits)
    assert crop_to_aspect(str(fits), "16:9") is None
