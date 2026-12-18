"""BrowserDriver._wait_media with a scripted muse.ai page (no Chromium)."""
from __future__ import annotations

import asyncio

import pytest

from muse2api.config import Settings
from muse2api.drivers.browser import driver as drv
from muse2api.drivers.browser.driver import BrowserDriver
from muse2api.errors import UpstreamRefused, UpstreamTimeout

VIDEO = {"src": "blob:video", "kind": "video", "tid": "video"}
_real_sleep = asyncio.sleep


class FakeSession:
    def __init__(self, cards=None):
        self.cards = cards or []
        self.clicked: list[str] = []

    async def evaluate(self, script, **_kw):
        if script == drv.dom.DESCRIBE_APPROVALS:
            return self.cards
        if "querySelector" in script and ".click()" in script and "=== " in script:
            label = script.split("=== ")[1].split(")")[0].strip('"')
            self.clicked.append(label)
            return True
        return None


class Page:
    """Feeds successive page states; the last one repeats."""

    def __init__(self, states):
        self.states = list(states)

    def next(self):
        return self.states.pop(0) if len(self.states) > 1 else self.states[0]


def _driver(tmp_path, monkeypatch, page, session):
    d = BrowserDriver(Settings(_env_file=None, data_dir=tmp_path / "data", driver="browser"))
    sent, denied = [], []

    async def state(_tab):
        return page.next()

    async def send(_tab, text):
        sent.append(text)

    async def deny(_tab):
        denied.append(True)

    monkeypatch.setattr(d, "_state", state)
    monkeypatch.setattr(d, "_send", send)
    monkeypatch.setattr(d, "_deny_approvals", deny)
    monkeypatch.setattr(d, "_MEDIA_GRACE", {"video": 0.0})
    monkeypatch.setattr(d, "_ATTACH_AFTER_SILENCE", {"video": 0.0, "image": 0.0})
    monkeypatch.setattr(drv.asyncio, "sleep", lambda _s: _real_sleep(0))
    tab = drv._Tab(account_id="a", context_id="c", target_id="t", session=session)
    return d, tab, sent, denied


def _text(count, text, **extra):
    return {"agentCount": count, "lastText": text, "generating": False, "attachments": [], **extra}


async def test_question_is_answered_in_chat_then_media_arrives(tmp_path, monkeypatch):
    page = Page([_text(1, "Which mood should the video have?"), _text(1, "Which mood should the video have?"),
                 {"agentCount": 2, "attachments": [VIDEO]}])
    d, tab, sent, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    asked = []

    async def ask(q):
        asked.append(q)
        return {"text": "calm"}

    att = await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 30, None, None, ask)
    assert att == VIDEO
    assert asked[0]["kind"] == "question" and sent == ["calm"]


async def test_payment_approval_is_denied_without_asking(tmp_path, monkeypatch):
    session = FakeSession([{"text": "Upgrade to Pro to render in HD", "buttons": ["Upgrade", "Deny"]}])
    page = Page([{"approval": True, "attachments": []}, {"agentCount": 1, "attachments": [VIDEO]}])
    d, tab, _, denied = _driver(tmp_path, monkeypatch, page, session)

    async def ask(_q):
        raise AssertionError("payment cards must not reach the operator")

    assert await d._wait_media(tab, {"attachments": []}, "video", 30, None, None, ask) == VIDEO
    assert denied == [True] and session.clicked == []


async def test_other_approval_goes_to_operator_and_clicks_choice(tmp_path, monkeypatch):
    session = FakeSession([{"text": "Allow muse to save the video to a public link?", "buttons": ["Allow", "Deny"]}])
    page = Page([{"approval": True, "attachments": []}, {"agentCount": 1, "attachments": [VIDEO]}])
    d, tab, _, denied = _driver(tmp_path, monkeypatch, page, session)

    async def ask(q):
        assert q["kind"] == "approval" and q["options"] == ["Allow", "Deny"]
        return {"choice": "Allow"}

    assert await d._wait_media(tab, {"attachments": []}, "video", 30, None, None, ask) == VIDEO
    assert session.clicked == ["Allow"] and denied == []


async def test_without_callback_text_only_reply_still_fails(tmp_path, monkeypatch):
    # After the "please attach" nudge muse.ai posts another text-only bubble.
    page = Page([_text(1, "Handed the render to Kling."), _text(1, "Handed the render to Kling."),
                 _text(2, "It is rendering on Kling.")])
    d, tab, sent, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    with pytest.raises(UpstreamRefused):
        await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 5, None, None)
    assert len(sent) == 1  # the single "please attach" nudge


async def test_progress_update_waits_then_operator_can_give_up(tmp_path, monkeypatch):
    page = Page([_text(1, "Handed the render to Kling, it will arrive later.")])
    d, tab, _, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    asked = []

    async def ask(q):
        asked.append(q)
        return {"choice": "Give up"}

    with pytest.raises(UpstreamTimeout):
        await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 0.05, None, None, ask)
    assert [q["kind"] for q in asked] == ["stalled"]
    assert "Kling" in asked[0]["text"]


async def test_keep_waiting_is_bounded(tmp_path, monkeypatch):
    page = Page([_text(1, "Still rendering elsewhere.")])
    d, tab, _, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    asked = []

    async def ask(q):
        asked.append(q)
        return {"choice": "Keep waiting"}

    with pytest.raises(UpstreamTimeout):
        await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 0.02, None, None, ask)
    assert len(asked) == BrowserDriver._MAX_STALL_PROMPTS


def _clock(monkeypatch, step: float):
    now = [0.0]

    def tick():
        now[0] += step
        return now[0]

    monkeypatch.setattr(drv.time, "monotonic", tick)


async def test_an_undelivered_message_fails_fast_instead_of_waiting_for_the_timeout(tmp_path, monkeypatch):
    unsent = {"agentCount": 0, "lastText": "", "generating": False, "attachments": [], "undelivered": True}
    d, tab, sent, _ = _driver(tmp_path, monkeypatch, Page([unsent]), FakeSession())
    _clock(monkeypatch, 5.0)
    with pytest.raises(drv.UpstreamError, match="did not receive"):
        await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 1200, None, None)
    assert sent == []


async def test_a_slow_but_delivered_render_is_not_mistaken_for_an_unsent_message(tmp_path, monkeypatch):
    # Generating (stop button shown) with the marker text somewhere on the page: keep waiting.
    rendering = {"agentCount": 1, "lastText": "Generating video", "generating": True, "attachments": [],
                 "undelivered": True}
    page = Page([rendering] * 20 + [{"agentCount": 1, "attachments": [VIDEO]}])
    d, tab, _, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    _clock(monkeypatch, 5.0)
    assert await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 1200, None, None) == VIDEO


async def test_a_progress_note_is_not_answered_with_the_attach_nudge(tmp_path, monkeypatch):
    # muse.ai writes what it is about to do, then works on (no stop button between steps).
    note = _text(1, "Generating this Conan close-up for you — matching the style reference.")
    page = Page([note] * 30 + [{"agentCount": 1, "attachments": [VIDEO]}])
    d, tab, sent, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    monkeypatch.setattr(d, "_ATTACH_AFTER_SILENCE", {"video": 1000.0})
    _clock(monkeypatch, 5.0)
    assert await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 1200, None, None) == VIDEO
    assert sent == []


async def test_a_long_silent_progress_note_still_gets_the_nudge(tmp_path, monkeypatch):
    note = _text(1, "I need to load the media namespace.")
    page = Page([note] * 200)
    d, tab, sent, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    monkeypatch.setattr(d, "_ATTACH_AFTER_SILENCE", {"video": 60.0})
    _clock(monkeypatch, 5.0)
    with pytest.raises((UpstreamRefused, UpstreamTimeout)):
        await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 600, None, None)
    assert len(sent) == 1 and "attach the final video" in sent[0]


async def test_each_new_message_restarts_the_quiet_time(tmp_path, monkeypatch):
    notes = [_text(1, "Generating."), _text(2, "Still generating, adding the room."), _text(3, "Finishing the line art.")]
    # Each note stands about 40 s, all three about 120 s: only a restarting quiet time stays under 60 s.
    page = Page([n for n in notes for _ in range(10)] + [{"agentCount": 3, "attachments": [VIDEO]}])
    d, tab, sent, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    monkeypatch.setattr(d, "_ATTACH_AFTER_SILENCE", {"video": 60.0})
    _clock(monkeypatch, 1.0)
    assert await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 1200, None, None) == VIDEO
    assert sent == []


def test_final_and_progress_replies_are_told_apart() -> None:
    assert drv.looks_final("Done — the sheet passed QC.")
    assert drv.looks_final("Here is the close-up of Conan.")
    assert drv.looks_final("Sorry, I can't generate that image.")
    assert not drv.looks_final("Generating this Conan close-up for you — matching the style reference.")
    assert not drv.looks_final("This brief matches a frame already in the workspace, so I'll verify that file before generating a duplicate.")
    assert not drv.looks_final("Bạn muốn một khung hình anime kiểu Conan — mình sẽ dựng đúng phong cách và bố cục đó.")
    assert not drv.looks_final("User wants image generation. Need to load media namespace.")


FAILED_REPLY = ("Khải, I tried to generate that 5-second video from the first frame. The video generator "
                "failed with an internal error, so no clip was produced.")


async def test_a_reported_generation_failure_ends_the_request_without_the_attach_nudge(tmp_path, monkeypatch):
    # 2026-12-04: muse.ai said its generator failed; the nudge only got "there's no final video
    # file", and the task waited for the media timeout.
    d, tab, sent, _ = _driver(tmp_path, monkeypatch, Page([_text(1, FAILED_REPLY)]), FakeSession())
    with pytest.raises(UpstreamRefused, match="generation failed"):
        await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 1200, None, None, None)
    assert sent == []


def test_failure_replies_are_told_apart_from_progress_and_success() -> None:
    assert drv.looks_failed(FAILED_REPLY)
    assert drv.looks_failed("Sorry, I couldn't generate the video this time.")
    assert drv.looks_failed("Tạo video không thành công do lỗi nội bộ.")
    assert not drv.looks_failed("Generating the 5-second clip from your first frame now.")
    assert not drv.looks_failed("Here's your video: the three walk toward the door in the rain.")


def test_the_vietnamese_login_page_reads_as_logged_out() -> None:
    head = "Tải ứng dụng xuống Muse, AI hỗ trợ bạn hoàn thành công việc Đăng nhập hoặc tạo tài khoản".lower()
    assert any(hint in head for hint in drv.dom.LOGIN_HINTS)


class SlowPage(Page):
    """A state that is an exception is raised, as a CDP read that timed out."""

    def next(self):
        state = super().next()
        if isinstance(state, BaseException):
            raise state
        return state


async def test_a_few_slow_page_reads_do_not_fail_the_render(tmp_path, monkeypatch):
    page = SlowPage([TimeoutError(), TimeoutError(), {"agentCount": 1, "attachments": [VIDEO]}])
    d, tab, _, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    assert await d._wait_media(tab, {"attachments": []}, "video", 30, None, None, None) == VIDEO


async def test_a_page_that_never_answers_fails_as_upstream(tmp_path, monkeypatch):
    from muse2api.errors import UpstreamError

    page = SlowPage([TimeoutError()])
    d, tab, _, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    with pytest.raises(UpstreamError, match="did not answer"):
        await d._wait_media(tab, {"attachments": []}, "video", 30, None, None, None)


async def test_a_video_limit_reply_fails_a_video_at_once(tmp_path, monkeypatch):
    from muse2api.errors import UpstreamVideoLimitError

    reply = ("I checked — there's no final video file to attach. The generation was blocked by the "
             "7-day video limit, so no MP4 was created for this shot.")
    page = Page([_text(1, reply)])
    d, tab, _, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    with pytest.raises(UpstreamVideoLimitError, match="video limit"):
        await d._wait_media(tab, {"agentCount": 0, "attachments": []}, "video", 30, None, None, None)


async def test_an_image_or_chat_reply_naming_the_video_limit_is_not_a_limit(tmp_path, monkeypatch):
    reply = "Videos allowed by the 7-day video limit: unknown — not reported."
    d = BrowserDriver(Settings(_env_file=None, data_dir=tmp_path / "data", driver="browser"))

    class S:
        async def evaluate(self, *_a, **_k):
            return {"agentCount": 1, "lastText": reply, "generating": False, "attachments": [], "tail": reply}

    tab = drv._Tab(account_id="a", context_id="c", target_id="t", session=S())
    assert (await d._state(tab))["lastText"] == reply
    image = {"src": "blob:img", "kind": "image", "tid": "image"}
    page = Page([_text(1, reply), {"agentCount": 2, "attachments": [image]}])
    d2, tab2, _, _ = _driver(tmp_path, monkeypatch, page, FakeSession())
    assert await d2._wait_media(tab2, {"agentCount": 0, "attachments": []}, "image", 30, None, None, None) == image
