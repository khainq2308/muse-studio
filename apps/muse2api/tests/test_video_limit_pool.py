"""muse.ai's video limit blocks video on one account, not images, and fails fast when all hit it."""
from __future__ import annotations

import time

import pytest

from muse2api.accounts.model import Account
from muse2api.accounts.pool import VIDEO_LIMIT_BLOCK_SECONDS, AccountPool
from muse2api.errors import UpstreamVideoLimitError


@pytest.fixture
def pool(tmp_path):
    from muse2api.config import Settings

    p = AccountPool(Settings(_env_file=None, data_dir=tmp_path))  # type: ignore[call-arg]
    return p


def _acc(i: str) -> Account:
    return Account(id=i, label=i, cookies={"hatch_sess": "x"})


def test_a_video_limit_blocks_video_only_and_all_blocked_fails_fast(pool):
    a, b = _acc("a"), _acc("b")
    pool._accounts = {"a": a, "b": b}
    pool._inflight = {"a": 0, "b": 0}
    pool._apply_result(a, UpstreamVideoLimitError("limit"))
    now = time.time()
    assert a.meta["kind_blocked_until"]["video"] > now + VIDEO_LIMIT_BLOCK_SECONDS - 60
    assert a.status.value != "cooling"  # images and chat still work on it
    assert pool._kind_blocked("video", now) == {"a"}
    assert pool._kind_blocked(None, now) == set()
    assert pool.video_limit_until() is None  # b may still make video
    pool._apply_result(b, UpstreamVideoLimitError("limit"))
    assert pool.video_limit_until() is not None


async def test_the_gateway_refuses_video_at_once_when_every_account_hit_the_limit(pool):
    from muse2api.drivers.base import VideoRequest
    from muse2api.services.gateway import Gateway

    a = _acc("a")
    pool._accounts = {"a": a}
    pool._inflight = {"a": 0}
    pool._apply_result(a, UpstreamVideoLimitError("limit"))

    class NoDriver:
        async def generate_video(self, *_a, **_k):
            raise AssertionError("no render may start")

    gw = Gateway.__new__(Gateway)
    gw.pool, gw.driver = pool, NoDriver()
    with pytest.raises(UpstreamVideoLimitError, match="every muse.ai account"):
        await gw.generate_video(VideoRequest(model="muse-video", prompt="x"))


def test_videos_are_counted_and_the_block_ends_when_the_oldest_leaves_the_window(pool):
    from muse2api.accounts.pool import VIDEO_WINDOW_SECONDS, video_times

    a = _acc("a")
    pool._accounts = {"a": a}
    pool._inflight = {"a": 0}
    pool._apply_result(a, None, "video")
    pool._apply_result(a, None, "video")
    pool._apply_result(a, None, "image")  # images do not count
    now = time.time()
    times = video_times(a, now)
    assert len(times) == 2
    pool._apply_result(a, UpstreamVideoLimitError("limit"), "video")
    assert a.meta["video_limit_seen_at"]["videos_in_window"] == 2
    assert abs(a.meta["video_limit_until"] - (times[0] + VIDEO_WINDOW_SECONDS)) < 1


def test_videos_older_than_seven_days_drop_out(pool):
    from muse2api.accounts.pool import VIDEO_WINDOW_SECONDS, video_times

    a = _acc("a")
    old = time.time() - VIDEO_WINDOW_SECONDS - 10
    a.meta["video_times"] = [old]
    assert video_times(a, time.time()) == []
