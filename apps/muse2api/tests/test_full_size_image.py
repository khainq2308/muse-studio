"""Generated images come from muse.ai's viewer at full size, not from the 498 px chat preview."""

from __future__ import annotations

import base64

import pytest

from muse2api.config import Settings
from muse2api.drivers.browser import dom
from muse2api.drivers.browser.driver import BrowserDriver, _Tab

PREVIEW = "blob:https://muse.ai/preview"
FULL = "blob:https://muse.ai/full"


class _Session:
    """Answers the viewer script with ``viewer`` and serves bytes per blob URL."""

    def __init__(self, viewer: dict, blobs: dict[str, bytes]) -> None:
        self.viewer, self.blobs, self.calls = viewer, blobs, []

    async def evaluate(self, expr, **_):
        if expr == dom.open_full_image(PREVIEW):
            self.calls.append("open")
            return self.viewer
        if expr == dom.CLOSE_VIEWER:
            self.calls.append("close")
            return 0
        for url, data in self.blobs.items():
            if expr == dom.fetch_as_base64(url):
                self.calls.append(f"fetch {url}")
                return {"ok": True, "mime": "image/webp", "b64": base64.b64encode(data).decode()}
        if any(expr == dom.fetch_as_base64(u) for u in (PREVIEW, FULL)):
            return {"ok": False, "err": "revoked"}
        raise AssertionError(f"unexpected script: {expr[:80]}")

    async def close(self) -> None:
        pass


@pytest.fixture
def driver(tmp_path) -> BrowserDriver:
    return BrowserDriver(Settings(_env_file=None, data_dir=tmp_path))  # type: ignore[call-arg]


ATT = {"src": PREVIEW, "kind": "image", "w": 498, "h": 280}


async def test_the_viewer_image_is_downloaded_before_the_viewer_closes(driver):
    session = _Session({"ok": True, "src": FULL, "w": 1920, "h": 1080}, {FULL: b"big", PREVIEW: b"small"})
    result = await driver._download_full_image(_Tab("a0", "ctx", "t", session), ATT)  # type: ignore[arg-type]
    assert result.data == b"big" and (result.width, result.height) == (1920, 1080)
    assert session.calls == ["open", f"fetch {FULL}", "close"]


async def test_no_larger_image_falls_back_to_the_preview(driver):
    session = _Session({"ok": False, "err": "no larger image in the viewer"}, {PREVIEW: b"small"})
    result = await driver._download_full_image(_Tab("a0", "ctx", "t", session), ATT)  # type: ignore[arg-type]
    assert result.data == b"small" and result.width == 498
    assert session.calls == ["open", f"fetch {PREVIEW}", "close"]


async def test_a_failed_full_download_falls_back_to_the_preview(driver):
    session = _Session({"ok": True, "src": FULL, "w": 1920, "h": 1080}, {PREVIEW: b"small"})
    result = await driver._download_full_image(_Tab("a0", "ctx", "t", session), ATT)  # type: ignore[arg-type]
    assert result.data == b"small"
    assert session.calls[0] == "open" and session.calls[-1] == "close"


def test_the_viewer_script_targets_the_preview_and_waits_for_a_larger_image():
    script = dom.open_full_image(PREVIEW)
    assert dom.q(dom.ATTACHMENT) in script and PREVIEW in script
    assert "closest('button')" in script and "naturalWidth || 0) > before" in script
