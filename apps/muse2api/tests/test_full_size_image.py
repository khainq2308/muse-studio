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

    def __init__(self, viewer: dict, blobs: dict[str, bytes], dialogs: list[int] | None = None) -> None:
        self.viewer, self.blobs, self.calls = viewer, blobs, []
        # Dialogs open after the synthetic Escape, then after the real one.
        self.dialogs = list(dialogs or [0])

    async def evaluate(self, expr, **_):
        if expr == dom.open_full_image(PREVIEW):
            self.calls.append("open")
            return self.viewer
        if expr == dom.CLOSE_VIEWER:
            self.calls.append("close")
            return self.dialogs.pop(0)
        if expr == dom.OPEN_DIALOGS:
            self.calls.append("count")
            return self.dialogs.pop(0) if len(self.dialogs) > 1 else self.dialogs[0]
        for url, data in self.blobs.items():
            if expr == dom.fetch_as_base64(url):
                self.calls.append(f"fetch {url}")
                return {"ok": True, "mime": "image/webp", "b64": base64.b64encode(data).decode()}
        if any(expr == dom.fetch_as_base64(u) for u in (PREVIEW, FULL)):
            return {"ok": False, "err": "revoked"}
        raise AssertionError(f"unexpected script: {expr[:80]}")

    async def send(self, method, params=None):
        if params and params.get("type") == "keyDown":
            self.calls.append(f"key {params['key']}")

    async def close(self) -> None:
        pass


@pytest.fixture
def driver(tmp_path) -> BrowserDriver:
    d = BrowserDriver(Settings(_env_file=None, data_dir=tmp_path))  # type: ignore[call-arg]
    d._VIEWER_CLOSE_PAUSE = 0  # type: ignore[misc]
    return d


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


async def test_a_viewer_that_ignores_the_synthetic_escape_gets_a_real_one(driver):
    session = _Session({"ok": True, "src": FULL, "w": 1920, "h": 1080}, {FULL: b"big"}, dialogs=[1, 0])
    tab = _Tab("a0", "ctx", "t", session)
    await driver._download_full_image(tab, ATT)  # type: ignore[arg-type]
    assert session.calls[-4:] == ["close", "key Escape", "key Escape", "count"]
    assert not tab.stale


async def test_a_viewer_that_will_not_close_retires_the_tab(driver):
    session = _Session({"ok": True, "src": FULL, "w": 1920, "h": 1080}, {FULL: b"big"}, dialogs=[1, 1])
    tab = _Tab("a0", "ctx", "t", session)
    result = await driver._download_full_image(tab, ATT)  # type: ignore[arg-type]
    assert result.data == b"big" and tab.stale


def test_the_viewer_script_targets_the_preview_and_waits_for_a_larger_image():
    script = dom.open_full_image(PREVIEW)
    assert dom.q(dom.ATTACHMENT) in script and PREVIEW in script
    assert "closest('button')" in script and "naturalWidth || 0) > before" in script
    # The gallery's thumbnails (the request's own attachments) are as wide as the result: the
    # image on show is ranked by its area on screen.
    assert "getBoundingClientRect" in script and "area(b) - area(a)" in script


# --- videos shown as a poster (muse.ai, 2026-12-18) ----------------------------------------------

POSTER = "blob:https://muse.ai/poster"
VIDEO = "blob:https://muse.ai/video"


class _VideoSession(_Session):
    def __init__(self, viewer: dict, blobs: dict[str, bytes]) -> None:
        super().__init__(viewer, blobs, dialogs=[0])

    async def evaluate(self, expr, **kw):
        if expr == dom.open_video_viewer(POSTER):
            self.calls.append("open video")
            return self.viewer
        return await super().evaluate(expr, **kw)


async def test_a_poster_video_is_downloaded_from_the_viewer_then_the_viewer_closes(driver):
    session = _VideoSession({"ok": True, "src": VIDEO, "w": 1280, "h": 720, "duration": 5}, {VIDEO: b"mp4"})
    att = {"src": POSTER, "kind": "video", "poster": True, "w": 0, "h": 0}
    result = await driver._download_viewer_video(_Tab("a0", "ctx", "t", session), att)  # type: ignore[arg-type]
    assert result.data == b"mp4" and result.kind == "video" and (result.width, result.height) == (1280, 720)
    assert session.calls == ["open video", f"fetch {VIDEO}", "close"]


async def test_a_poster_video_the_viewer_cannot_show_is_an_upstream_error(driver):
    from muse2api.errors import UpstreamError

    session = _VideoSession({"ok": False, "err": "no video in the viewer"}, {})
    att = {"src": POSTER, "kind": "video", "poster": True}
    with pytest.raises(UpstreamError, match="no video in the viewer"):
        await driver._download_viewer_video(_Tab("a0", "ctx", "t", session), att)  # type: ignore[arg-type]
    assert session.calls[-1] == "close"
    assert session.calls.count("open video") == driver._VIEWER_ATTEMPTS


async def test_a_viewer_that_times_out_once_is_opened_again(driver):
    class Flaky(_VideoSession):
        opened = 0

        async def evaluate(self, expr, **kw):
            if expr == dom.open_video_viewer(POSTER):
                self.opened += 1
                if self.opened == 1:
                    raise TimeoutError
            return await super().evaluate(expr, **kw)

    session = Flaky({"ok": True, "src": VIDEO, "w": 1280, "h": 720, "duration": 5}, {VIDEO: b"mp4"})
    att = {"src": POSTER, "kind": "video", "poster": True}
    result = await driver._download_viewer_video(_Tab("a0", "ctx", "t", session), att)  # type: ignore[arg-type]
    assert result.data == b"mp4" and session.opened == 2


def test_the_chat_state_counts_a_poster_in_a_video_wrapper_as_a_video():
    assert "tid.endsWith('-video')" in dom.CHAT_STATE and "poster" in dom.CHAT_STATE
    script = dom.open_video_viewer(POSTER)
    assert dom.q(dom.VIDEO_WRAPPER) in script and "data-hatch-video-poster" in script
    assert "[role=dialog] video" in script
