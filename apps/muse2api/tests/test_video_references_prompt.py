"""The browser driver names each attachment's role when a video carries references."""
from __future__ import annotations

import pytest

from muse2api.config import Settings
from muse2api.drivers.base import InputImage, MediaResult, VideoRequest
from muse2api.drivers.browser.driver import BrowserDriver

FRAME = InputImage(b"frame", "image/png")
REF = InputImage(b"ref", "image/png")


@pytest.fixture
def driver(tmp_path, monkeypatch):
    drv = BrowserDriver(Settings(_env_file=None, data_dir=tmp_path / "data", driver="browser"))
    calls: list = []

    async def fake_generate(account, prompt, images, kind, *rest):
        calls.append((prompt, images))
        return MediaResult(data=b"v", mime="video/mp4", kind="video")

    monkeypatch.setattr(drv, "_generate", fake_generate)
    return drv, calls


async def test_first_frame_comes_first_and_references_are_named(driver):
    drv, calls = driver
    await drv.generate_video(None, VideoRequest(prompt="walk in", model="m", first_frame=FRAME,
                                                reference_images=[REF, REF]))
    prompt, images = calls[0]
    assert images == [FRAME, REF, REF]
    assert "3 images are attached" in prompt and "FIRST attached image" in prompt
    assert "appearance references only" in prompt and "walk in" in prompt


async def test_first_frame_alone_keeps_the_old_instruction(driver):
    drv, calls = driver
    await drv.generate_video(None, VideoRequest(prompt="walk in", model="m", first_frame=FRAME))
    prompt, images = calls[0]
    assert images == [FRAME]
    assert prompt.startswith("Animate the attached image into a video.")


async def test_references_without_a_first_frame_are_not_used_as_frames(driver):
    drv, calls = driver
    await drv.generate_video(None, VideoRequest(prompt="walk in", model="m", reference_images=[REF]))
    prompt, images = calls[0]
    assert images == [REF]
    assert "do not copy their composition" in prompt
