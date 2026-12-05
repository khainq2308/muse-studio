"""The browser driver reconnects when its browser-level CDP socket was dropped."""

from __future__ import annotations

import pytest

from muse2api.accounts import Account
from muse2api.config import Settings
from muse2api.drivers.browser import driver as driver_module
from muse2api.drivers.browser.driver import BrowserDriver


class _Session:
    def __init__(self, url: str) -> None:
        self.url = url
        self.closed = False
        self.sent: list[str] = []

    async def send(self, method: str, params: dict | None = None, timeout: float = 30.0) -> dict:
        self.sent.append(method)
        return {"browserContextId": f"ctx@{self.url}"}

    async def close(self) -> None:
        self.closed = True


class _Chromium:
    port = 19999

    def __init__(self) -> None:
        self.url = "ws://browser/1"
        self.starts = 0

    async def start(self) -> str:
        self.starts += 1
        return self.url


@pytest.fixture
def drv(tmp_path, monkeypatch) -> BrowserDriver:
    async def connect(url: str) -> _Session:
        return _Session(url)

    monkeypatch.setattr(driver_module.CDPSession, "connect", staticmethod(connect))
    d = BrowserDriver(Settings(_env_file=None, data_dir=tmp_path))
    d._chromium = _Chromium()
    return d


ACC = Account(id="a0", cookies={"hatch_sess": "x"})


async def test_health_reconnects_a_dropped_browser_session(drv):
    first = await drv._ensure_browser()
    first.closed = True
    health = await drv.health()
    assert health["ok"] is True
    assert drv._browser is not first and not drv._browser.closed
    assert drv._chromium.starts == 2


async def test_same_browser_keeps_contexts_a_relaunched_one_drops_them(drv):
    assert await drv._context(ACC) == "ctx@ws://browser/1"
    drv._browser.closed = True
    await drv._ensure_browser()
    assert drv._contexts == {"a0": "ctx@ws://browser/1"}

    drv._browser.closed = True
    drv._chromium.url = "ws://browser/2"
    # _context holds _ctx_lock while it reconnects; this must not deadlock.
    assert await drv._context(ACC) == "ctx@ws://browser/2"


async def test_health_reports_not_ready_when_reconnect_fails(drv):
    async def broken() -> str:
        raise RuntimeError("Chromium did not expose a DevTools endpoint")

    await drv._ensure_browser()
    drv._browser.closed = True
    drv._chromium.start = broken
    assert (await drv.health())["ok"] is False
