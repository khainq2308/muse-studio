"""A file muse.ai already delivered is not handed out again as a new result (2026-12-05)."""

from __future__ import annotations

import itertools

import pytest

from muse2api.accounts import Account
from muse2api.config import Settings
from muse2api.core.delivered import DeliveredMedia
from muse2api.drivers.base import MediaResult
from muse2api.drivers.browser.driver import BrowserDriver, _Tab
from muse2api.errors import UpstreamError

ACC = Account(id="a0", cookies={"hatch_sess": "x"})


class _Session:
    closed = False

    async def close(self) -> None:
        self.closed = True


def _driver(tmp_path, monkeypatch, deliveries: list[bytes]) -> tuple[BrowserDriver, list[str]]:
    drv = BrowserDriver(Settings(_env_file=None, data_dir=tmp_path))  # type: ignore[call-arg]
    ids = itertools.count()
    sent: list[str] = []
    queue = iter(deliveries)

    async def fake_open(account):
        return _Tab(account.id, "ctx", f"t{next(ids)}", _Session())  # type: ignore[arg-type]

    async def prepare(tab, prompt, images):
        return {"attachments": [], "agentCount": 0}

    async def wait_media(tab, base, kind, *rest):
        return {"src": "blob:x", "kind": kind}

    async def download(tab, att, kind):
        return MediaResult(data=next(queue), mime="video/mp4", kind="video")

    async def state(tab):
        return {"attachments": [{}], "agentCount": 1}

    async def send(tab, text):
        sent.append(text)

    for name, fn in (("_open_tab", fake_open), ("_prepare", prepare), ("_wait_media", wait_media),
                     ("_download", download), ("_state", state), ("_send", send)):
        monkeypatch.setattr(drv, name, fn)
    return drv, sent


async def _video(drv: BrowserDriver) -> MediaResult:
    return await drv._generate(ACC, "a train in the rain", [], "video", 60, None, None)


async def test_a_reused_file_gets_one_request_for_a_new_one(tmp_path, monkeypatch):
    drv, sent = _driver(tmp_path, monkeypatch, [b"clip-1", b"clip-1", b"clip-2"])
    assert (await _video(drv)).data == b"clip-1"
    assert sent == []
    assert (await _video(drv)).data == b"clip-2"
    assert len(sent) == 1 and "same video file" in sent[0] and "do not reuse" in sent[0]


async def test_a_file_reused_twice_fails_with_its_own_code(tmp_path, monkeypatch):
    drv, sent = _driver(tmp_path, monkeypatch, [b"clip-1", b"clip-1", b"clip-1"])
    await _video(drv)
    with pytest.raises(UpstreamError) as excinfo:
        await _video(drv)
    assert excinfo.value.code == "upstream_reused_media" and excinfo.value.retryable
    assert len(sent) == 1


async def test_the_index_survives_a_restart(tmp_path, monkeypatch):
    drv, _ = _driver(tmp_path, monkeypatch, [b"clip-1"])
    await _video(drv)
    again, sent = _driver(tmp_path, monkeypatch, [b"clip-1", b"clip-3"])
    assert (await _video(again)).data == b"clip-3" and len(sent) == 1


def test_the_index_is_bounded_and_tolerates_a_broken_file(tmp_path):
    path = tmp_path / "delivered_media.json"
    index = DeliveredMedia(path, limit=2)
    for digest in ("a", "b", "c"):
        index.add(digest)
    assert not index.seen("a") and index.seen("b") and index.seen("c")
    assert DeliveredMedia(path, limit=2).seen("c")
    path.write_text("{not json")
    assert not DeliveredMedia(path).seen("c")
