"""Browser driver: operates the muse.ai web client in headless Chromium over CDP.

Design notes
------------
* One Chromium process; each account gets its own *browser context* (isolated
  cookie jar), so switching accounts never requires clearing cookies.
* One tab per account, reused across requests. Per-account serialisation is
  guaranteed by the account pool (``MUSE2API_ACCOUNT_MAX_CONCURRENCY=1``).
* A follow-up from the same user stays on that tab when the new ``messages``
  continue the conversation already on the page. Anything else opens a fresh
  thread, so two users never share a page.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import logging
import os
import re
import subprocess
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from types import MappingProxyType
from typing import Any, Literal, cast
from urllib.parse import urlsplit

from ...accounts.model import Account
from ...config import Settings
from ...core.delivered import DeliveredMedia
from ...core.prompt import followup_text
from ...errors import (
    Muse2APIError,
    UpstreamAuthError,
    UpstreamError,
    UpstreamQuotaError,
    UpstreamRefused,
    UpstreamTimeout,
    UpstreamVideoLimitError,
)
from ...upstream import muse
from ..base import (
    ChatRequest,
    DriverCapabilities,
    ImageRequest,
    InputImage,
    MediaResult,
    MuseDriver,
    ProgressCallback,
    SessionInfo,
    VideoRequest,
)
from . import dom, html_markdown
from .cdp import CDPError, CDPSession
from .chromium import ChromiumProcess, find_chromium
from .html_markdown import html_to_markdown

log = logging.getLogger(__name__)

# Approval cards about money are always denied, never shown to the operator.
_PAYMENT_RE = re.compile(
    r"\b(buy|purchase|credits?|upgrade|subscri\w*|billing|payment|pay|checkout|top.?up|paid plan)\b"
    r"|mua|thanh to\u00e1n|n\u00e2ng c\u1ea5p|n\u1ea1p ti\u1ec1n",
    re.IGNORECASE,
)


def is_payment_request(text: str) -> bool:
    return bool(_PAYMENT_RE.search(text or ""))


# Quoted speech: a progress update often repeats the shot's line ("hỏi “Xe cuối đi chưa ông?”").
_QUOTED = re.compile(r"“[^”]*”|\"[^\"]*\"|「[^」]*」|『[^』]*』|«[^»]*»")


def looks_like_question(text: str) -> bool:
    """muse.ai asking the operator something, as opposed to a progress update.

    A question mark inside quotes is a line of dialogue being described, not a question to the
    operator (2026-12-18: "Đang tạo video …: Thu Hà … hỏi “Xe cuối đi chưa ông?” rồi chờ" held a
    take in awaiting_input).
    """
    tail = _QUOTED.sub("", (text or "").strip())[-400:]
    return "?" in tail or "\uff1f" in tail


# A reply that reads as finished or refused ("Here is the frame", "Done", "I can't …"), as opposed
# to a progress note muse.ai posts between steps while it still works ("Generating this close-up
# now", "I need to load the media namespace", "mình sẽ dựng …"). Only the first may get the
# "please attach" nudge right away: sent after a progress note it lands in the middle of the
# render (2026-10-30, eight times in one day).
_FINAL_RE = re.compile(
    r"\b(?:here(?:'s| is| are)|done|finished|completed?|i(?:'ve| have) (?:generated|created|made|rendered|"
    r"finished|saved)|saved|attached|passed qc|can(?:no|')t|unable|not able|sorry|policy)\b"
    r"|đã (?:tạo|xong|lưu|hoàn thành)|xong rồi|đây là|không thể|xin lỗi",
    re.IGNORECASE,
)
_PROGRESS_RE = re.compile(
    r"\b(?:generating|creating|rendering|drawing|working on|i'll|i will|i'm going to|i am going to|"
    r"let me|i need to|need to|going to|about to|on it|before generating)\b|mình sẽ|tôi sẽ|để mình|đang\s",
    re.IGNORECASE,
)


def looks_final(text: str) -> bool:
    """muse.ai's reply reads as finished or refused, not as a note between two steps."""
    return bool(_FINAL_RE.search(text or "")) and not _PROGRESS_RE.search(text or "")


# muse.ai saying its own generator failed and nothing was made (2026-12-04, image-to-video:
# "The video generator failed with an internal error, so no clip was produced."). Asking it to
# attach the file then only got "there's no final video file", and the task waited for the
# media timeout. These replies end the request at once.
_GENERATION_FAILED_RE = re.compile(
    r"\b(?:generat\w* failed|failed with an (?:internal )?error|internal error|no (?:clip|video|image|file) "
    r"was (?:produced|generated|created)|(?:couldn't|could not|wasn't able to|was unable to) "
    r"(?:generate|create|render|produce))\b"
    r"|(?:tạo|sinh|dựng) (?:video|ảnh|clip)? ?(?:không thành công|thất bại|bị lỗi)|lỗi nội bộ"
    r"|không tạo được (?:video|ảnh|clip)",
    re.IGNORECASE,
)


def looks_failed(text: str) -> bool:
    """muse.ai's reply says the generation failed and nothing was produced."""
    return bool(_GENERATION_FAILED_RE.search(text or ""))


# Opt-in per-request tracing (MUSE2API_DEBUG_PROMPT=1): which thread a request
# went to (new or reused), the full prompt as sent, the fill length the page
# reported, and the bubble counts/index the reply was read from. Prompts are
# user content already in transit; credentials are never logged.
_DEBUG_PROMPT = os.environ.get("MUSE2API_DEBUG_PROMPT", "") not in ("", "0")


def _prompt_debug(message: str) -> None:
    if _DEBUG_PROMPT:
        log.info("prompt-debug %s", message)


POLL_INTERVAL = 0.15
STABLE_POLLS_DONE = 4
STABLE_POLLS_FORCE = 40
# Past this many assistant bubbles the page gets slow and a new thread is cheaper.
HOT_BUBBLE_LIMIT = 16
# A new thread often shows "Connecting..." for 10-30s and then answers normally.
STALL_GIVE_UP = 45.0
QUOTA_CACHE_SECONDS = 1800.0


def quota_cache_seconds() -> float:
    """``MUSE2API_QUOTA_CACHE_S`` (read here: config.py has no knob for it)."""
    try:
        return max(0.0, float(os.environ.get("MUSE2API_QUOTA_CACHE_S", QUOTA_CACHE_SECONDS)))
    except ValueError:
        return QUOTA_CACHE_SECONDS


class AccountBusy(Muse2APIError):
    """Every tab of the account is serving a request; a quota read never takes one over."""

    status_code = 409
    error_type = "server_error"
    code = "account_busy"


def is_thread_url(url: str) -> bool:
    """A real muse conversation, not the empty "new thread" page."""
    path = urlsplit(url).path.rstrip("/")
    return path.startswith("/thread/") and path != "/thread/new"


def _common_prefix(a: str, b: str) -> str:
    limit = min(len(a), len(b))
    i = 0
    while i < limit and a[i] == b[i]:
        i += 1
    return a[:i]


class SnapshotDeltas:
    """Turn cumulative page snapshots into append-only stream deltas.

    The page's reply text is not prefix-stable while it grows (a closing
    code fence or ``**`` marker moves as lines are added), so a delta taken
    straight from one snapshot can contradict the next. Only the prefix two
    consecutive snapshots agree on is stable enough to send, and only when
    it extends what the client already received (``sent``): a delta is
    never emitted that is not an extension of ``sent``, so joining the
    deltas can never duplicate or garble text. ``finish`` flushes the
    remainder once the reply is final, or returns ``None`` when the final
    text diverges from ``sent`` (the difference cannot be retracted).
    """

    def __init__(self) -> None:
        self.sent = ""
        self._previous = ""

    def feed(self, current: str) -> str:
        stable = _common_prefix(self._previous, current)
        self._previous = current
        if len(stable) > len(self.sent) and stable.startswith(self.sent):
            delta = stable[len(self.sent):]
            self.sent = stable
            return delta
        return ""

    def finish(self, final: str) -> str | None:
        if final.startswith(self.sent):
            delta = final[len(self.sent):]
            self.sent = final
            return delta
        return None


@dataclass
class Tab:
    account_id: str
    context_id: str
    target_id: str
    session: CDPSession
    hint: str | None = None
    turns: list[tuple[str, str]] = field(default_factory=list[tuple[str, str]])
    image_count: int = 0
    thread_url: str = ""
    quota_note: str = ""
    """Last ignored quota-hint snippet, so a page polled every 0.6s logs it once."""
    warm: bool = False
    """The page shows a started thread holding only the warm-up exchange."""
    busy: bool = False
    stale: bool = False
    """Cookies were renewed; close this tab once it is idle."""
    closed: bool = False

    @property
    def has_state(self) -> bool:
        return bool(self.turns or self.thread_url)


_Tab = Tab

_DRIVER_PATH = Path(__file__).resolve()
_HTML_MARKDOWN_PATH = Path(html_markdown.__file__).resolve()


def _git_commit() -> str:
    """Short commit of the checkout this code runs from; 'unknown' otherwise."""
    for parent in Path(__file__).resolve().parents:
        if not (parent / ".git").exists():
            continue
        try:
            done = subprocess.run(
                ["git", "-C", str(parent), "rev-parse", "--short", "HEAD"],
                capture_output=True, text=True, timeout=5, check=False)
            if done.returncode == 0 and done.stdout.strip():
                return done.stdout.strip()
        except (OSError, subprocess.SubprocessError):
            pass
        break
    return "unknown"


class BrowserDriver(MuseDriver):
    name = "browser"
    capabilities = DriverCapabilities(
        chat=True, chat_images=True, image=True, image_edit=True, video=True,
        video_first_frame=True, video_references=True, renew_session=True, quota=True,
    )

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._chromium: ChromiumProcess | None = None
        self._browser: CDPSession | None = None
        self._browser_ws_url = ""
        self._browser_lock = asyncio.Lock()
        # One browser context (cookie jar) per account, holding up to
        # account_max_concurrency tabs; each request checks one tab out.
        self._contexts: dict[str, str] = {}
        self._tabs: dict[str, list[Tab]] = {}
        self._opening: dict[str, int] = {}
        self._tab_cond = asyncio.Condition()
        self._delivered = DeliveredMedia(Path(settings.data_dir) / "delivered_media.json")
        self._ctx_lock = asyncio.Lock()
        # Last quota snapshot per account (see ``quota``) and the lock serialising reads.
        self._quota_cache: dict[str, dict[str, Any]] = {}
        self._quota_locks: dict[str, asyncio.Lock] = {}
        self._warming: dict[str, asyncio.Task[None]] = {}

    # ------------------------------------------------------------ lifecycle
    async def startup(self) -> None:
        # Build identity first: if a stale gateway is still running somewhere,
        # its log shows a different commit/paths than the code just deployed.
        log.info("browser driver build: commit=%s driver.py=%s html_markdown=%s",
                 _git_commit(), _DRIVER_PATH, _HTML_MARKDOWN_PATH)
        exe = find_chromium(self.settings.chromium_path)
        self._chromium = ChromiumProcess(
            exe, self.settings.cdp_port, self.settings.profile_dir,
            headless=self.settings.headless, proxy=self.settings.browser_proxy,
            data_dir=self.settings.data_dir,
        )
        ws_url = await self._chromium.start()
        self._browser = await CDPSession.connect(ws_url)
        self._browser_ws_url = ws_url
        log.info("browser driver ready")

    async def _ensure_browser(self) -> CDPSession:
        """Return the browser-level CDP session, reconnecting when it was dropped.

        The socket can close while the gateway idles (sleep, a DevTools restart), and
        nothing reopened it, so every request failed with "cdp connection closed" until
        the gateway was restarted. Reattach to the running Chromium (or relaunch it);
        a relaunched browser has a new ws URL and none of the old browser contexts.
        """
        async with self._browser_lock:
            if self._browser is not None and not self._browser.closed:
                return self._browser
            if self._chromium is None:
                message = "chromium process was never started"
                raise RuntimeError(message)
            log.warning("browser CDP connection lost; reconnecting")
            ws_url = await self._chromium.start()
            self._browser = await CDPSession.connect(ws_url)
            if ws_url != self._browser_ws_url:
                # Not under _ctx_lock: _context() calls this while holding it.
                self._contexts.clear()
            self._browser_ws_url = ws_url
            log.info("browser CDP connection restored")
            return self._browser

    async def shutdown(self) -> None:
        for task in self._warming.values():
            task.cancel()
        for tabs in self._tabs.values():
            for tab in tabs:
                await self._close_tab(tab)
        if self._browser:
            await self._browser.close()
        if self._chromium:
            await self._chromium.stop()

    async def health(self) -> dict[str, Any]:
        ok = False
        if self._chromium is not None:
            try:
                ok = not (await self._ensure_browser()).closed
            except Exception as exc:  # noqa: BLE001 - reported as not ready
                log.warning("browser reconnect failed: %s", exc)
        tabs = [t for ts in self._tabs.values() for t in ts]
        return {"driver": self.name, "ok": ok, "tabs": len(tabs),
                "busy_tabs": sum(t.busy for t in tabs)}

    # ------------------------------------------------------------ tabs
    def _best_idle_tab(self, idle: list[Tab],
                       prefer: Callable[[Tab], bool] | None) -> Tab | None:
        """First idle tab matching ``prefer`` (any when ``prefer`` is None)."""
        return next((t for t in idle if prefer is None or prefer(t)), None)

    @staticmethod
    def _fallback_tab(idle: list[Tab]) -> Tab:
        """Idle tab without a conversation, else the first idle tab."""
        return next((t for t in idle if not t.has_state), idle[0])

    def _claim_or_plan(self, account: Account, tabs: list[Tab], limit: int,
                       prefer: Callable[[Tab], bool] | None) -> tuple[Tab | None, bool]:
        """Return (tab to use, or None; whether to open a fresh tab)."""
        idle = [t for t in tabs if not t.busy]
        idle.sort(key=lambda t: not t.warm)
        match = self._best_idle_tab(idle, prefer)
        can_open = len(tabs) + self._opening.get(account.id, 0) < limit
        if match is not None or (idle and not can_open):
            tab = match if match is not None else self._fallback_tab(idle)
            tab.busy = True
            return tab, False
        if can_open:
            self._opening[account.id] = self._opening.get(account.id, 0) + 1
            return None, True
        return None, False

    def _drop_dead_tabs(self, tabs: list[Tab]) -> list[Tab]:
        """Remove closed/stale tabs from ``tabs`` and return them for disposal."""
        dead: list[Tab] = []
        for t in [t for t in tabs
                  if t.closed or (not t.busy and (t.stale or t.session.closed))]:
            tabs.remove(t)
            dead.append(t)
        return dead

    async def _checkout(self, account: Account,
                        prefer: Callable[[Tab], bool] | None = None) -> Tab:
        """Reserve an idle tab of ``account``, opening a new one while under the
        per-account limit. An idle tab matching ``prefer`` wins; without one, a new
        tab beats reusing (and so wiping) a tab that holds another conversation.
        Pair every call with ``_checkin``."""
        limit = max(1, self.settings.account_max_concurrency)
        dead: list[Tab] = []
        tab: Tab | None = None
        async with self._tab_cond:
            while True:
                tabs = self._tabs.setdefault(account.id, [])
                dead.extend(self._drop_dead_tabs(tabs))
                tab, to_open = self._claim_or_plan(account, tabs, limit, prefer)
                if tab is not None or to_open:
                    break
                # The pool caps requests per account, so this only waits out a tab
                # that is still being closed.
                await self._tab_cond.wait()
        for t in dead:
            await self._close_tab(t)
        if tab:
            return tab
        try:
            tab = await self._open_tab(account)
        finally:
            async with self._tab_cond:
                self._opening[account.id] -= 1
                if tab:
                    tab.busy = True
                    self._tabs.setdefault(account.id, []).append(tab)
                self._tab_cond.notify_all()
        if tab is None:
            message = f"failed to open a tab for account {account.id}"
            raise UpstreamError(message)
        log.info("opened tab %d for account %s", len(self._tabs[account.id]), account.id)
        return tab

    async def _checkin(self, tab: Tab) -> None:
        # Free the tab before taking the lock: a request cancelled while waiting for
        # the lock (client gone) must not leave its tab marked busy for good.
        tab.busy = False
        await asyncio.shield(self._notify_tabs())
        if tab.stale:
            await self._close_tab(tab)

    async def _notify_tabs(self) -> None:
        async with self._tab_cond:
            self._tab_cond.notify_all()

    async def _browser_send(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        """Send a CDP command, reconnecting once on transport-level failure."""
        browser = await self._ensure_browser()
        try:
            return await browser.send(method, params)
        except Exception:  # noqa: BLE001 - reconnect and retry once on transport errors
            browser = await self._ensure_browser()
            return await browser.send(method, params)

    async def _context(self, account: Account) -> str:
        async with self._ctx_lock:
            # Reconnect first: a relaunched browser drops the cached contexts.
            await self._ensure_browser()
            if ctx := self._contexts.get(account.id):
                return ctx
            res = await self._browser_send(
                "Target.createBrowserContext", {"disposeOnDetach": False},
            )
            self._contexts[account.id] = res["browserContextId"]
            return res["browserContextId"]

    async def _open_tab(self, account: Account) -> Tab:
        if missing := muse.missing_session_cookies(account.cookies):
            message = f"account is missing session cookies: {', '.join(missing)}"
            raise UpstreamAuthError(message)
        await self._ensure_browser()
        if self._chromium is None:
            message = "chromium process was never started"
            raise RuntimeError(message)
        context_id = await self._context(account)
        # A window per tab: Chromium throttles background tabs of a shared window,
        # which made parallel requests on one account run one after another.
        target = await self._browser_send(
            "Target.createTarget",
            {"url": "about:blank", "browserContextId": context_id, "newWindow": True},
        )
        target_id = target["targetId"]
        session = await CDPSession.connect(
            f"ws://127.0.0.1:{self._chromium.port}/devtools/page/{target_id}",
        )
        for domain in ("Page", "Runtime", "Network"):
            await session.send(f"{domain}.enable")
        await session.send("Emulation.setFocusEmulationEnabled", {"enabled": True})
        await session.send("Page.setWebLifecycleState", {"state": "active"})
        await self._set_cookies(session, account)
        return Tab(account.id, context_id, target_id, session)

    async def _close_tab(self, tab: Tab) -> None:
        """Idempotent; marks the tab closed first so a cancelled close never leaves it
        counted as open or busy."""
        if tab.closed:
            return
        tab.closed, tab.busy = True, False
        await asyncio.shield(self._dispose_tab(tab))

    async def _dispose_tab(self, tab: Tab) -> None:
        async with self._tab_cond:
            tabs = self._tabs.get(tab.account_id, [])
            if tab in tabs:
                tabs.remove(tab)
            last = not tabs and not self._opening.get(tab.account_id)
            context_id = self._contexts.pop(tab.account_id, None) if last else None
            self._tab_cond.notify_all()
        await tab.session.close()
        if self._browser and not self._browser.closed:
            with contextlib.suppress(Exception):
                await self._browser.send("Target.closeTarget", {"targetId": tab.target_id})
            if context_id:
                with contextlib.suppress(Exception):
                    await self._browser.send(
                        "Target.disposeBrowserContext", {"browserContextId": context_id},
                    )

    @staticmethod
    async def _set_cookies(session: CDPSession, account: Account) -> None:
        floor = time.time() + 3600
        for name, value in account.cookies.items():
            if not value:
                continue
            exp = account.cookie_expires.get(name) or 0
            params = {
                "name": name,
                "value": value,
                "domain": ".muse.ai",
                "path": "/",
                "secure": True,
                # Never hand Chromium a past expiry; it would drop the cookie silently.
                "expires": exp if exp > floor else time.time() + 7 * 86400,
            }
            if name.startswith("__Host-"):
                # Chromium rejects __Host- cookies that carry a Domain attribute.
                params.pop("domain")
                params["url"] = "https://muse.ai/"
            await session.send("Network.setCookie", params)

    @staticmethod
    def _forget(tab: Tab) -> None:
        tab.warm = False
        tab.hint = None
        tab.turns = []
        tab.image_count = 0
        tab.thread_url = ""

    @staticmethod
    def _turn_pair_text(pair: Any) -> tuple[str, str] | None:
        """Render a (role, text) pair as strings when it really is a 2-item sequence."""
        try:
            first, second = pair
        except (TypeError, ValueError):
            return None
        return str(first), str(second)

    @staticmethod
    def _restore_turns(hot: dict[str, Any]) -> list[tuple[str, str]]:
        """Rebuild the saved turn list from a hot-page record."""
        turns: list[tuple[str, str]] = []
        for item in cast(list[Any], hot.get("turns") or []):
            if isinstance(item, (list, tuple)):
                converted = BrowserDriver._turn_pair_text(item)
                if converted is not None:
                    turns.append(converted)
        return turns

    @staticmethod
    def _parse_image_count(hot: dict[str, Any]) -> int:
        try:
            return int(hot.get("image_count") or 0)
        except (TypeError, ValueError):
            return 0

    def _load_hot(self, tab: Tab, account: Account) -> None:
        """Restore the last conversation after a restart or a new browser tab."""
        if tab.turns or tab.thread_url:
            return
        hot = account.meta.get("hot_page")
        if not isinstance(hot, dict):
            return
        hot_dict = cast(dict[str, Any], hot)
        tab.turns = self._restore_turns(hot_dict)
        tab.hint = hot_dict.get("hint") or None
        tab.thread_url = str(hot_dict.get("url") or "")
        tab.image_count = self._parse_image_count(hot_dict)

    def _save_hot(self, tab: Tab, account: Account, req: ChatRequest, url: str) -> None:
        if url:
            tab.thread_url = url
        tab.hint = req.conversation_hint
        tab.turns = req.turns
        tab.image_count = len(req.images)
        account.meta["hot_page"] = {
            "hint": req.conversation_hint or "",
            "turns": [list(turn) for turn in req.turns],
            "url": tab.thread_url,
            "image_count": tab.image_count,
        }

    async def _href(self, tab: Tab) -> str:
        try:
            return (await tab.session.evaluate("location.href")) or ""
        except CDPError:
            return ""

    def _same_thread(self, href: str, tab: Tab) -> bool:
        """``href`` is a real conversation page, matching the tab's saved thread."""
        if not is_thread_url(href):
            return False
        if not tab.thread_url:
            return True
        return urlsplit(href).path.rstrip("/") == urlsplit(tab.thread_url).path.rstrip("/")

    def _chat_blocked(self, state: dict[str, Any]) -> bool:
        """True when the page cannot take another message right now."""
        if state.get("generating"):
            return True
        if any(hint in state.get("tail", "") for hint in dom.STALL_HINTS):
            return True
        return (state.get("agentCount") or 0) >= HOT_BUBBLE_LIMIT

    async def _on_thread(self, tab: Tab) -> bool:
        """The open page is the saved conversation and can take another message."""
        href = await self._href(tab)
        if not self._same_thread(href, tab):
            return False
        try:
            page: dict[str, Any] = await tab.session.evaluate(dom.PAGE_STATE) or {}
            state = await self._state(tab)
        except CDPError:
            return False
        if not (page.get("hasInput") and "Connecting..." not in (page.get("head") or "")):
            return False
        return not self._chat_blocked(state)

    _SOFT_NAV_TIMEOUT = 8.0

    async def _soft_new_thread(self, tab: Tab) -> bool:
        """Switch an already loaded muse.ai page to a blank thread without reloading it.
        False means the caller should fall back to a full navigation."""
        with contextlib.suppress(CDPError, TimeoutError):
            if not await tab.session.evaluate(dom.SOFT_NEW_THREAD, timeout=5.0):
                return False
            deadline = time.monotonic() + self._SOFT_NAV_TIMEOUT
            while time.monotonic() < deadline:
                await asyncio.sleep(0.25)
                if await tab.session.evaluate(dom.FRESH_THREAD, timeout=5.0):
                    return True
        return False

    async def _new_thread(self, tab: Tab) -> None:
        self._forget(tab)
        if await self._soft_new_thread(tab):
            return
        await tab.session.send("Page.navigate", {"url": muse.NEW_THREAD_URL})
        deadline = time.monotonic() + self.settings.page_ready_timeout
        state: dict[str, Any] = {}
        while time.monotonic() < deadline:
            await asyncio.sleep(0.25)
            # A busy page can leave Runtime.evaluate unanswered while it loads; poll again.
            with contextlib.suppress(CDPError, TimeoutError):
                state = await tab.session.evaluate(dom.PAGE_STATE, timeout=5.0) or {}
                # Ready is not enough: the app may have redirected the
                # navigation back to the previous thread, whose composer would
                # silently take this request's prompt.
                if state.get("ready") and state.get("path") == "/thread/new":
                    return
        head = (state.get("head") or "").lower()
        if any(h in head for h in dom.LOGIN_HINTS):
            message = "muse.ai redirected to login; cookies are no longer valid"
            raise UpstreamAuthError(message)
        message = "muse.ai page did not become ready"
        raise UpstreamTimeout(message)

    # ------------------------------------------------------------ input
    async def _attach(self, tab: Tab, images: list[InputImage]) -> None:
        for idx, img in enumerate(images):
            ext = img.mime.split("/")[-1].replace("jpeg", "jpg")
            res: dict[str, Any] | None = await tab.session.evaluate(
                dom.attach_file(base64.b64encode(img.data).decode(), img.mime, f"input_{idx}.{ext}"),
            )
            if not (res or {}).get("ok"):
                message = f"failed to attach image: {(res or {}).get('err')}"
                raise UpstreamError(message)
        if images:
            await asyncio.sleep(1.0)

    async def _send(self, tab: Tab, prompt: str) -> None:
        res: dict[str, Any] | None = await tab.session.evaluate(dom.fill_input(prompt))
        if not (res or {}).get("ok"):
            message = f"cannot fill chat input: {(res or {}).get('err')}"
            raise UpstreamError(message)
        _prompt_debug(f"fill page_len={(res or {}).get('len')} prompt_len={len(prompt)}")
        if (res or {}).get("len") != len(prompt):
            log.warning("chat input holds %s chars, prompt has %s — the page "
                        "truncated the prompt", (res or {}).get("len"), len(prompt))
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if await tab.session.evaluate(dom.CLICK_SEND) == "clicked":
                return
            await asyncio.sleep(0.1)
        for kind in ("keyDown", "keyUp"):
            await tab.session.send(
                "Input.dispatchKeyEvent",
                {"type": kind, "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13,
                 **({"text": "\r"} if kind == "keyDown" else {})},
            )
        await asyncio.sleep(0.5)
        if not await tab.session.evaluate(dom.INPUT_EMPTY):
            message = "send button not found and Enter did not submit"
            raise UpstreamError(message)

    def _quota_hint_snippet(self, tail: str) -> tuple[str, str] | None:
        """(hit, snippet) when the page tail carries a quota hint."""
        low = tail.lower()
        hit = next((h for h in dom.QUOTA_HINTS if h in low), None)
        if hit is None:
            return None
        i = low.find(hit)
        snippet = " ".join(tail[max(0, i - 120):i + 120].split())
        return hit, snippet

    @staticmethod
    def _raise_on_video_limit(tab: Tab, state: dict[str, Any]) -> None:
        """muse.ai's finished reply to a video request says the video limit is used up."""
        if state.get("generating"):
            return
        reply = state.get("lastText", "")
        low = reply.lower()
        limit = next((h for h in dom.VIDEO_LIMIT_HINTS if h in low), None)
        if limit is None:
            return
        i = low.find(limit)
        snippet = " ".join(reply[max(0, i - 120):i + 120].split())
        log.warning("video limit in reply on %s: %s", tab.thread_url or "new thread", snippet)
        raise UpstreamVideoLimitError(f"muse.ai reports the account's video limit is used up: …{snippet}…")

    async def _state(self, tab: Tab) -> dict[str, Any]:
        state: dict[str, Any] = await tab.session.evaluate(dom.CHAT_STATE) or {}
        # The bubble's innerText is the *rendered* text: markdown markers are
        # lost and zero-width renderer artifacts leak in. Convert the bubble's
        # HTML back to markdown so lastText is the reply's source form. The
        # rendered text stays as the fallback if conversion ever fails.
        if state.get("lastHtml"):
            try:
                state["lastText"] = html_to_markdown(state["lastHtml"]) \
                    or state.get("lastText", "")
            except Exception:  # noqa: BLE001 - polling must not die on one bad page
                log.warning("bubble HTML to markdown failed; using rendered text",
                            exc_info=True)
        tail = state.get("tail", "")
        hint = self._quota_hint_snippet(tail)
        if hint is None:
            return state
        hit, snippet = hint
        # The page tail also holds the prompt and the thread-history sidebar, and
        # matching it cooled down accounts whose images muse.ai went on to deliver.
        # Only a finished agent reply that says so counts; anything else is logged.
        reply = state.get("lastText", "").lower()
        if not state.get("generating") and hit in reply:
            log.warning("quota hint %r in reply on %s: %s", hit,
                        tab.thread_url or "new thread", snippet)
            message = f"muse.ai reports the account is out of quota: …{snippet}…"
            raise UpstreamQuotaError(message)
        if snippet != tab.quota_note:
            tab.quota_note = snippet
            log.info("ignoring quota hint %r outside the reply on %s: %s", hit,
                     tab.thread_url or "new thread", snippet)
        return state

    async def _prepare(self, tab: Tab, prompt: str, images: list[InputImage]) -> dict[str, Any]:
        await self._new_thread(tab)
        base = await self._state(tab)
        await self._attach(tab, images)
        await self._send(tab, prompt)
        return base

    async def _deny_approvals(self, tab: Tab) -> None:
        denied: list[Any] = await tab.session.evaluate(dom.DENY_APPROVALS) or []
        for what in denied:
            log.info("denied muse.ai %s", str(what).lower())

    # ------------------------------------------------------------ chat
    async def _live_continuation(self, tab: Tab) -> bool:
        """This tab already shows the stored conversation, even if its URL is still /thread/new."""
        last_user = next((text for role, text in reversed(tab.turns) if role == "user"), "")
        if not last_user:
            return False
        try:
            page: dict[str, Any] = await tab.session.evaluate(dom.PAGE_STATE) or {}
            if not page.get("hasInput"):
                return False
            state = await self._state(tab)
            present = await tab.session.evaluate(
                f"!!(document.body && document.body.innerText.includes({dom.q(last_user[:80])}))",
            )
        except CDPError:
            return False
        return bool(present) and not self._chat_blocked(state)

    async def _open_saved(self, tab: Tab) -> None:
        tab.warm = False
        await tab.session.send("Page.navigate", {"url": tab.thread_url})
        deadline = time.monotonic() + self.settings.page_ready_timeout
        while time.monotonic() < deadline:
            await asyncio.sleep(0.25)
            if await self._on_thread(tab):
                return
        message = "saved conversation did not become ready"
        raise UpstreamTimeout(message)

    async def _pick_chat_tab(self, account: Account, req: ChatRequest) -> Tab:
        """Select a tab for the request: named conversations reuse their tab."""
        hint = req.conversation_hint or ""
        if hint:
            # A named conversation reuses the tab already holding it; a new one takes
            # a warm thread rather than opening a cold tab.
            def owned(t: Tab) -> bool:
                return t.has_state and (t.hint or "") == hint

            has_own = any(owned(t) for t in self._tabs.get(account.id, []))
            return await self._checkout(
                account, prefer=owned if has_own else (lambda t: owned(t) or t.warm))
        # No identity (no `user` field): never latch onto a tab another
        # anonymous request was using, or two clients without `user`
        # would share one thread. Prefer a fresh/stateless tab instead.
        return await self._checkout(account, prefer=lambda t: not t.has_state)

    async def _open_fresh_thread(self, tab: Tab, account: Account, hint: str) -> bool:
        """Drop any stale hot-page hint and start a thread on ``tab``.

        True when a new thread was navigated to (not a warm one)."""
        saved = account.meta.get("hot_page")
        if isinstance(saved, dict) and (cast(dict[str, Any], saved).get("hint") or "") == hint:
            account.meta.pop("hot_page", None)
        if tab.warm:
            log.info("using a warm thread")
            _prompt_debug("thread=warm (started thread, warm-up history only)")
            self._forget(tab)
            return False
        log.info("opening a new thread")
        _prompt_debug("thread=new")
        await self._new_thread(tab)
        return True

    async def _continue_existing_thread(self, tab: Tab, follow: str,
                                        images: list[InputImage]) -> tuple[str, list[InputImage]] | None:
        """Continue the tab's thread when usable; else return None to open fresh."""
        _prompt_debug("thread=reused (follow-up on the saved conversation)")
        if await self._on_thread(tab) or await self._live_continuation(tab):
            log.info("reusing hot page %s", tab.thread_url or "open page")
            return follow, images[tab.image_count:]
        if tab.thread_url:
            log.info("reopening %s", tab.thread_url)
            await self._open_saved(tab)
            return follow, images[tab.image_count:]
        return None

    async def _try_continue(self, tab: Tab, req: ChatRequest, hint: str,
                            ) -> tuple[str, list[InputImage]] | None:
        """Attempt to continue the saved conversation; None when a fresh thread is needed."""
        same_owner = bool(hint) and (tab.hint or "") == hint
        if not (tab.turns and same_owner):
            return None
        follow = followup_text(tab.turns, req.turns)
        if not (follow and len(req.images) >= tab.image_count):
            return None
        if not (tab.thread_url or await self._live_continuation(tab)):
            return None
        return await self._continue_existing_thread(tab, follow, req.images)

    async def _resolve_thread(self, tab: Tab, account: Account, req: ChatRequest,
                              hint: str) -> tuple[str, list[InputImage], bool]:
        """Decide whether to continue the tab's thread or open a fresh one.

        The flag is True when a new thread was navigated to."""
        # The saved conversation (restored after a restart) may only go into a
        # tab while no other tab of the account already holds a conversation.
        if hint and not any(t.has_state for t in self._tabs.get(account.id, []) if t is not tab):
            self._load_hot(tab, account)
        continued = await self._try_continue(tab, req, hint)
        if continued is not None:
            return (*continued, False)
        # Anonymous requests never continue a thread, even if the tab happens to
        # hold one: without an identity there is no way to know it is the same
        # client, so open a new thread and send the full prompt instead.
        fresh = await self._open_fresh_thread(tab, account, hint)
        return req.prompt, req.images, fresh

    async def _begin_chat(self, account: Account, req: ChatRequest):
        """Send ``req`` on the saved conversation when it continues that page."""
        hint = req.conversation_hint or ""
        tab = await self._pick_chat_tab(account, req)
        previous_url = ""
        with contextlib.suppress(Exception):  # the URL only feeds a guard
            previous_url = await self._href(tab)
        _prompt_debug(f"begin hint={hint!r} tab_url_before={previous_url!r} "
                      f"tab_warm={tab.warm} tab_turns={len(tab.turns)}")
        try:
            prompt, images, fresh = await self._resolve_thread(tab, account, req, hint)
            base = await self._state(tab)
            if fresh and base.get("agentCount"):
                # The navigation claimed a fresh thread but the page still
                # shows the previous conversation: sending here would post
                # into that thread, and polling could read its bubbles.
                log.warning("new thread still shows %s agent bubbles; "
                            "navigating again", base.get("agentCount"))
                await self._new_thread(tab)
                base = await self._state(tab)
                if base.get("agentCount"):
                    message = ("could not open a fresh thread: the page still "
                               "shows the previous conversation")
                    raise UpstreamError(message)
            if fresh:
                base["previousUrl"] = previous_url
            _prompt_debug(f"base agent_count={base.get('agentCount')} "
                          f"base_last_len={len(base.get('lastText', ''))} "
                          f"prompt_len={len(prompt)} prompt>>>{prompt}<<<")
            await self._attach(tab, images)
            await self._send(tab, prompt)
        except CDPError as exc:
            await self._close_tab(tab)
            await self._checkin(tab)
            message = f"browser error: {exc}"
            raise UpstreamError(message) from exc
        except BaseException:
            self._forget(tab)
            await self._checkin(tab)
            raise
        else:
            return tab, base

    def _enforce_stream_deadlines(self, req: ChatRequest, elapsed: float,
                                  *, got_first: bool) -> None:
        """Raise when the stream exceeds the overall or first-token deadlines."""
        if elapsed > req.timeout:
            message = "assistant reply timed out"
            raise UpstreamTimeout(message)
        if not got_first and elapsed > req.first_token_timeout:
            message = "no first token from assistant"
            raise UpstreamTimeout(message)

    @staticmethod
    def _raise_if_stalled(elapsed: float, st: dict[str, Any]) -> None:
        """Raise when the upstream workspace is stuck connecting."""
        if elapsed > STALL_GIVE_UP and any(h in st.get("tail", "") for h in dom.STALL_HINTS):
            message = "upstream workspace is stuck connecting"
            raise UpstreamTimeout(message)

    @staticmethod
    def _stream_settled(st: dict[str, Any], stable: int) -> bool:
        """True when the reply has been stable long enough to finalise."""
        return (not st.get("generating") and stable >= STABLE_POLLS_DONE) or stable >= STABLE_POLLS_FORCE

    async def _finish_stream(self, tab: Tab, account: Account, req: ChatRequest,
                             *, finished: bool) -> None:
        """Persist/release the tab after the stream ends."""
        # Only a named conversation is kept: an anonymous one can never be
        # continued, so holding it would just keep the tab from counting as fresh.
        if finished and req.conversation_hint:
            url = ""
            for _ in range(10):
                url = await self._href(tab)
                if is_thread_url(url):
                    break
                await asyncio.sleep(0.2)
            self._save_hot(tab, account, req, url if is_thread_url(url) else "")
            if tab.thread_url:
                log.info("saved hot page %s", tab.thread_url)
            else:
                log.info("reply finished but the thread url was not ready yet")
        else:
            self._forget(tab)
        await self._checkin(tab)
        self.prewarm(account)

    async def _reject_previous_thread(self, tab: Tab, base: dict[str, Any]) -> None:
        """Refuse a first reply that arrived on the thread the request left."""
        previous = base.get("previousUrl") or ""
        if not (previous and is_thread_url(previous)):
            return
        current = await self._href(tab)
        if current and (urlsplit(current).path.rstrip("/")
                        == urlsplit(previous).path.rstrip("/")):
            message = "the page went back to the previous thread; its reply was discarded"
            raise UpstreamError(message)

    async def _poll_reply(self, tab: Tab, base: dict[str, Any],
                          req: ChatRequest) -> AsyncIterator[str]:
        """Yield each new reply snapshot until the reply is finished.

        Ends without a final yield when the request is cancelled; raises
        ``UpstreamTimeout`` on timeouts and a stalled page. The caller owns
        the tab's checkin via ``_finish_stream``.
        """
        base_count = base.get("agentCount", 0)
        started = time.monotonic()
        last: str | None = None
        stable, got_first = 0, False
        while True:
            if req.cancel and req.cancel.is_set():
                return
            elapsed = time.monotonic() - started
            self._enforce_stream_deadlines(req, elapsed, got_first=got_first)
            await asyncio.sleep(POLL_INTERVAL)
            st = await self._state(tab)
            if st.get("approval"):
                await self._deny_approvals(tab)
                continue
            text = st.get("lastText", "")
            # Only a NEW bubble counts: a text change in an existing bubble
            # is the previous reply still rendering, never this request's.
            is_new = st.get("agentCount", 0) > base_count
            if is_new and not got_first:
                await self._reject_previous_thread(tab, base)
            if not is_new or not text:
                self._raise_if_stalled(elapsed, st)
                continue
            got_first = True
            if text != last:
                last, stable = text, 0
                yield text
                continue
            stable += 1
            if self._stream_settled(st, stable):
                _prompt_debug(
                    f"reply done agent_count={st.get('agentCount')} "
                    f"bubble_index={(st.get('agentCount') or 1) - 1} "
                    f"final_len={len(text)}")
                _prompt_debug(
                    f"final bubble html>>>{(st.get('lastHtml') or '')[:4000]}<<<")
                return

    async def chat_stream(self, account: Account, req: ChatRequest) -> AsyncIterator[str]:
        _prompt_debug(f"request mode=stream model={req.model} hint={req.conversation_hint!r}")
        tab, base = await self._begin_chat(account, req)
        deltas = SnapshotDeltas()
        final = ""
        finished = False
        try:
            async for text in self._poll_reply(tab, base, req):
                final = text
                delta = deltas.feed(text)
                if delta:
                    yield delta
            finished = not (req.cancel and req.cancel.is_set())
            if finished:
                tail = deltas.finish(final)
                if tail is None:
                    # The page replaced text the client already received; an
                    # append-only stream cannot retract it.
                    log.warning("final reply diverges from the streamed text "
                                "on %s; keeping the streamed prefix",
                                tab.thread_url or "new thread")
                elif tail:
                    yield tail
        except CDPError as exc:
            await self._close_tab(tab)
            message = f"browser error: {exc}"
            raise UpstreamError(message) from exc
        finally:
            await self._finish_stream(tab, account, req, finished=finished)

    async def chat_complete(self, account: Account, req: ChatRequest) -> str:
        """The final reply snapshot itself, not a join of streamed deltas."""
        _prompt_debug(f"request mode=complete model={req.model} hint={req.conversation_hint!r}")
        tab, base = await self._begin_chat(account, req)
        final = ""
        finished = False
        try:
            async for text in self._poll_reply(tab, base, req):
                final = text
            finished = not (req.cancel and req.cancel.is_set())
        except CDPError as exc:
            await self._close_tab(tab)
            message = f"browser error: {exc}"
            raise UpstreamError(message) from exc
        else:
            return final
        finally:
            await self._finish_stream(tab, account, req, finished=finished)

    # ------------------------------------------------------------ warm threads
    _WARM_REPLY_TIMEOUT = 90.0
    _WARM_RETRY_DELAY = 60.0
    _WARM_MAX_FAILED_ROUNDS = 3

    def prewarm(self, account: Account) -> None:
        """Top up ``account``'s warm threads in the background (``MUSE2API_WARM_THREADS``)."""
        if self.settings.warm_threads <= 0 or self._browser is None:
            return
        task = self._warming.get(account.id)
        if task and not task.done():
            return
        self._warming[account.id] = asyncio.create_task(self._fill_warm(account))

    async def _fill_warm(self, account: Account) -> None:
        """Warm the missing threads in parallel, round after round, until the account has
        enough. A failed round (a cold page load often times out) is retried after a
        pause, up to ``_WARM_MAX_FAILED_ROUNDS`` in a row."""
        failed = 0
        while True:
            batch: list[Tab] = []
            while (tab := await self._checkout_for_warming(account, len(batch))) is not None:
                batch.append(tab)
            if not batch:
                return
            results = await asyncio.gather(*(self._warm_one(account, t) for t in batch))
            if all(results):
                failed = 0
                continue
            failed += 1
            if failed >= self._WARM_MAX_FAILED_ROUNDS:
                return
            await asyncio.sleep(self._WARM_RETRY_DELAY)

    async def _warm_one(self, account: Account, tab: Tab) -> bool:
        try:
            await self._warm_up(tab)
        except Exception as exc:  # noqa: BLE001 - warmup failures are non-fatal
            self._forget(tab)
            if isinstance(exc, CDPError):
                await self._close_tab(tab)
            log.warning("warming a thread for %s failed: %s", account.id, exc)
            return False
        finally:
            await self._checkin(tab)
        log.info("warm thread ready for account %s", account.id)
        return True

    def _has_warm_slot(self, tabs: list[Tab], pending: int) -> bool:
        """The account still has warm threads missing (counting ``pending`` ones)."""
        return sum(t.warm for t in tabs) + pending < self.settings.warm_threads

    def _free_slots(self, account: Account, tabs: list[Tab]) -> int:
        """Idle tabs left for warming once one tab per live request is reserved."""
        idle = len([t for t in tabs if not (t.busy or t.stale or t.session.closed)])
        limit = max(1, self.settings.account_max_concurrency)
        return idle + limit - len(tabs) - self._opening.get(account.id, 0)

    async def _checkout_for_warming(self, account: Account, pending: int = 0) -> Tab | None:
        """A tab to warm, but only while the account has warm threads missing (counting
        the ``pending`` ones being warmed) and a slot is still left for a real request."""
        async with self._tab_cond:
            tabs = [t for t in self._tabs.get(account.id, []) if not t.closed]
            if not self._has_warm_slot(tabs, pending):
                return None
            if self._free_slots(account, tabs) < 2:
                return None
        return await self._checkout(account, prefer=lambda t: not t.has_state and not t.warm)

    async def _warm_up(self, tab: Tab) -> None:
        await self._new_thread(tab)
        base = (await self._state(tab)).get("agentCount", 0)
        await self._send(tab, self.settings.warm_prompt)
        deadline = time.monotonic() + self._WARM_REPLY_TIMEOUT
        last, stable = None, 0
        while time.monotonic() < deadline:
            await asyncio.sleep(POLL_INTERVAL)
            st = await self._state(tab)
            if st.get("approval"):
                await self._deny_approvals(tab)
                continue
            text = st.get("lastText", "")
            if st.get("agentCount", 0) <= base or not text:
                continue
            if text != last:
                last, stable = text, 0
            elif not st.get("generating") and (stable := stable + 1) >= STABLE_POLLS_DONE:
                tab.warm = True
                return
        message = "no reply to the warm-up message"
        raise UpstreamTimeout(message)

    # ------------------------------------------------------------ media
    @staticmethod
    def _media_prompt(prompt: str, kind: str, size: str | None, duration: int | None = None) -> str:
        hints: list[str] = []
        if size:
            hints.append(f"aspect ratio {size}")
        if duration:
            hints.append(f"{duration} seconds long")
        verb = "Generate an image" if kind == "image" else "Generate a video"
        suffix = f" ({', '.join(hints)})" if hints else ""
        return f"{verb}{suffix}: {prompt}"

    # muse.ai posts a completion sentence ("Here's your video…") a few seconds
    # before the media attachment's blob src is ready, so a reply that is "text
    # only" right now may still be finalising. Keep waiting this long for the
    # attachment to appear/load before treating the reply as a refusal.
    _MEDIA_GRACE = MappingProxyType({"video": 90.0, "image": 8.0})
    # A text-only reply that does not read as finished (a progress note) gets the "please attach"
    # nudge only after it has stood unchanged this long.
    _ATTACH_AFTER_SILENCE = MappingProxyType({"video": 240.0, "image": 120.0})
    # The timeout is soft while muse.ai is visibly still working (stop button
    # shown or attachment loading): giving up then threw away images that landed
    # a minute later, and the failover started the whole generation over.
    _OVERRUN_FACTOR = 2.5
    # A request with no reply and an unsent marker after this long was not delivered.
    _UNDELIVERED_AFTER = 30.0

    # Times the operator is asked whether to keep waiting after the timeout.
    _MAX_STALL_PROMPTS = 3

    async def _answer_approvals(self, tab: _Tab, on_question) -> bool:
        """Let the operator decide a pending approval card; payment cards are denied.

        Returns True when a card was denied.
        """
        cards = await tab.session.evaluate(dom.DESCRIBE_APPROVALS) or []
        card = cards[0] if cards else {}
        text, buttons = card.get("text", ""), card.get("buttons") or []
        if not buttons or is_payment_request(" ".join([text, *buttons])):
            await self._deny_approvals(tab)
            return True
        answer = await on_question({"kind": "approval", "text": text, "options": buttons})
        if answer.get("choice"):
            if not await tab.session.evaluate(dom.click_approval(answer["choice"])):
                log.warning("approval button %r vanished; denying", answer["choice"])
                await self._deny_approvals(tab)
                return True
            return False
        await self._send(tab, answer.get("text", ""))
        return False

    # Page state reads that may time out in a row before a render counts as failed (30 s each).
    _SLOW_READS_ALLOWED = 6

    async def _wait_media(self, tab: _Tab, base: dict, kind: str, timeout: float,
                          on_progress, cancel: asyncio.Event | None,
                          on_question=None) -> dict:
        base_atts = len(base.get("attachments", []))
        base_count = base.get("agentCount", 0)
        grace = self._MEDIA_GRACE.get(kind, 8.0)
        started = time.monotonic()
        text_done_at: float | None = None
        seen: tuple[int, str] | None = None
        denied = asked_to_attach = busy = False
        answered: set[str] = set()
        stall_prompts = slow_reads = 0
        while True:
            elapsed = time.monotonic() - started
            if elapsed >= timeout and not (busy and elapsed < timeout * self._OVERRUN_FACTOR):
                if on_question is None or stall_prompts >= self._MAX_STALL_PROMPTS:
                    break
                # Nothing yet (often muse.ai handed the render to another service):
                # let the operator keep waiting, nudge the chat, or give up.
                stall_prompts += 1
                answer = await on_question({
                    "kind": "stalled", "options": ["Keep waiting", "Give up"],
                    "text": f"muse.ai has not delivered the {kind} after {elapsed:.0f}s. "
                            f"Last message: {(await self._state(tab)).get('lastText', '')[:1500]}",
                })
                if answer.get("choice") == "Give up":
                    break
                if answer.get("text"):
                    await self._send(tab, answer["text"])
                    base_count = (await self._state(tab)).get("agentCount", base_count)
                started, text_done_at = time.monotonic(), None
                continue
            if cancel and cancel.is_set():
                raise asyncio.CancelledError
            await asyncio.sleep(0.6)
            try:
                st = await self._state(tab)
                slow_reads = 0
            except TimeoutError:
                # A busy page (several renders at once) can take longer than one CDP call allows;
                # one slow read is not a failed render (2026-12-18: three takes crashed on it).
                slow_reads += 1
                if slow_reads > self._SLOW_READS_ALLOWED:
                    raise UpstreamError(f"muse.ai page did not answer for {slow_reads} reads in a row") from None
                log.warning("%s: page state read timed out (%d in a row); still waiting", kind, slow_reads)
                continue
            if kind == "video":
                # Only while waiting for a video: a chat that merely talks about the limit
                # must not block the account (2026-12-18).
                self._raise_on_video_limit(tab, st)
            if st.get("approval"):
                if on_question is None:
                    await self._deny_approvals(tab)
                    denied = True
                else:
                    asked_at = time.monotonic()
                    denied = await self._answer_approvals(tab, on_question) or denied
                    started += time.monotonic() - asked_at  # waiting on the operator is not render time
                text_done_at = None
                continue
            new_atts = st.get("attachments", [])[base_atts:]
            fresh = [a for a in new_atts if a.get("src") and a.get("kind") == kind]
            if fresh:
                return fresh[-1]
            busy = bool(st.get("generating")) or any(kind in (a.get("tid") or "") for a in new_atts)
            elapsed = time.monotonic() - started
            # The message never reached muse.ai (no reply, nothing generating, an
            # "unsent"/"still sending" marker): fail now instead of waiting for the media
            # timeout. Nothing was generated, so the caller may safely send it again.
            if (elapsed > self._UNDELIVERED_AFTER and not busy and not new_atts
                    and st.get("agentCount", 0) <= base_count
                    and (st.get("undelivered")
                         or any(h in st.get("tail", "") for h in dom.STALL_HINTS))):
                raise UpstreamError(f"muse.ai did not receive the {kind} request (message not "
                                    f"delivered after {elapsed:.0f}s); nothing was generated")
            if on_progress:
                on_progress(min(95, int(elapsed / timeout * 100)))
            # An attachment node for this kind is on the page but its (blob) src
            # has not loaded yet -> media is still finalising, keep waiting.
            if any(kind in (a.get("tid") or "") for a in new_atts):
                text_done_at = None
                continue
            # No attachment yet. The reply may be genuinely text-only (a refusal),
            # or the attachment may simply lag the completion sentence.
            text = st.get("lastText", "")
            if (st.get("agentCount", 0), text) != seen:
                # A new or longer message: muse.ai is still talking, the quiet time starts again.
                seen, text_done_at = (st.get("agentCount", 0), text), None
            if st.get("agentCount", 0) > base_count and text and not st.get("generating"):
                if text_done_at is None:
                    text_done_at = time.monotonic()
                elif time.monotonic() - text_done_at >= grace:
                    if on_question and looks_like_question(text) and text not in answered:
                        # muse.ai asked something: the operator answers in the same chat.
                        answered.add(text)
                        asked_at = time.monotonic()
                        answer = await on_question({"kind": "question", "text": text, "options": []})
                        started += time.monotonic() - asked_at
                        await self._send(tab, answer.get("text") or answer.get("choice") or "")
                        base_count, text_done_at = st.get("agentCount", 0), None
                        continue
                    if looks_failed(text):
                        raise UpstreamRefused(f"muse.ai reported that the {kind} generation failed: "
                                              f"{text[:200]}")
                    quiet = time.monotonic() - text_done_at
                    if (not asked_to_attach and not denied and not looks_final(text)
                            and quiet < self._ATTACH_AFTER_SILENCE.get(kind, 120.0)):
                        continue  # a progress note: muse.ai is between two steps
                    if not asked_to_attach:
                        # The agent often finishes with the file only in its workspace:
                        # after a denied upload, after post-processing that it shows as
                        # an image gallery (raw, QC crops and final mixed together), or
                        # when it recognises a repeat request and points at the earlier
                        # file. Asking once gets the final file attached in chat.
                        log.info("%s not attached (%s); asking for it in chat: %.120s", kind,
                                 "denied approval" if denied else "text-only reply", text)
                        await self._send(tab, f"Please attach the final {kind} file here in "
                                              "the chat" + (" instead of uploading it." if denied
                                                            else ", as a single attachment."))
                        asked_to_attach, text_done_at = True, None
                        base_count = st.get("agentCount", 0)
                        continue
                    # Last resort: media delivered as a link in the text bubble.
                    probe = await tab.session.evaluate(dom.LAST_BUBBLE_MEDIA) or {}
                    url = self._pick_media_url(probe.get("links", []), kind)
                    if url:
                        log.info("%s delivered as link in text bubble: %s", kind, url)
                        return {"src": url, "kind": kind}
                    log.info("%s: no media after %.0fs grace; links=%s html=%.300s",
                             kind, grace, probe.get("links", []), probe.get("html", ""))
                    if on_question:
                        # A progress update ("handed to another service"): keep waiting
                        # until the timeout, then the operator decides.
                        text_done_at = None
                        continue
                    raise UpstreamRefused(f"upstream replied with text only: {text[:200]}")
            else:
                text_done_at = None
        if busy:
            log.warning("%s still generating after %.0fs; giving up", kind, elapsed)
        message = f"{kind} generation timed out"
        raise UpstreamTimeout(message)

    _VIDEO_EXT = (".mp4", ".webm", ".mov", ".m4v")
    _IMAGE_EXT = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif")
    _MEDIA_HOSTS = ("videodelivery.net", "cloudflarestream.com", "cloudflarestorage.com",
                    "amazonaws.com", "storage.googleapis.com", "blob.core.windows.net",
                    "musecdn", "cdn.muse", "muse-cdn")
    _MEDIA_PATHS = ("/media/", "/download", "/dl/", "/video", "/attachment", "/files/")

    @classmethod
    def _pick_media_url(cls, links: list[str], kind: str) -> str | None:
        """Best media URL from a reply bubble, or None if nothing looks like one."""
        exts = cls._VIDEO_EXT if kind == "video" else cls._IMAGE_EXT

        def score(u: str) -> int:
            low = u.lower()
            path = low.split("?", 1)[0].split("#", 1)[0]
            if u.startswith("blob:") or path.endswith(exts):
                return 3
            if any(h in low for h in cls._MEDIA_HOSTS):
                return 2
            if any(seg in low for seg in cls._MEDIA_PATHS):
                return 1
            return 0

        cands = [u for u in links if u and not u.startswith(("mailto:", "javascript:"))]
        cands.sort(key=score, reverse=True)
        return cands[0] if cands and score(cands[0]) > 0 else None

    async def _download(self, tab: Tab, att: dict[str, Any], kind: str) -> MediaResult:
        res: dict[str, Any] = await tab.session.evaluate(dom.fetch_as_base64(att["src"]),
                                                         await_promise=True, timeout=300)
        if not (res or {}).get("ok"):
            message = f"failed to download generated {kind}: {(res or {}).get('err')}"
            raise UpstreamError(message)
        mime = res.get("mime") or ("video/mp4" if kind == "video" else "image/png")
        media_kind = cast(Literal["image", "video"], kind)
        return MediaResult(data=base64.b64decode(res["b64"]), mime=mime, kind=media_kind,
                           width=att.get("w") or None, height=att.get("h") or None)

    # Sent in the same thread when muse.ai hands back a file from an earlier request.
    _REUSED_NUDGE = ("That is the same {kind} file you delivered for an earlier request. Please "
                     "generate a new {kind} for this request now, from the instructions above; do "
                     "not reuse or re-attach an earlier file.")

    _VIEWER_ATTEMPTS = 3

    async def _download_viewer_video(self, tab: Tab, att: dict[str, Any]) -> MediaResult:
        """The video behind a chat poster: muse.ai only puts the <video> in its viewer (2026-12-18)."""
        last = "no answer"
        for _ in range(self._VIEWER_ATTEMPTS):
            try:
                found = await tab.session.evaluate(dom.open_video_viewer(att["src"]), await_promise=True,
                                                   timeout=60) or {}
                if found.get("ok") and found.get("src"):
                    return await self._download(
                        tab, {**att, "src": found["src"], "w": found.get("w"), "h": found.get("h")}, "video")
                last = found.get("err", "no answer")
            except TimeoutError:
                # A busy page can take longer than one call allows (2026-12-18); the video is
                # finished, so close the viewer and open it again rather than lose the take.
                last = "the page did not answer"
            finally:
                await self._close_viewer(tab)
        raise UpstreamError(f"the finished video could not be opened: {last}")

    async def _download_full_image(self, tab: Tab, att: dict[str, Any]) -> MediaResult:
        """The original image from muse.ai's viewer; the chat preview (498 px wide) if that fails."""
        try:
            full = await tab.session.evaluate(dom.open_full_image(att["src"]), await_promise=True,
                                              timeout=30) or {}
            if full.get("ok") and full.get("src"):
                try:
                    return await self._download(
                        tab, {**att, "src": full["src"], "w": full.get("w"), "h": full.get("h")}, "image")
                except UpstreamError as exc:
                    log.warning("full-size image download failed, using the chat preview: %s", exc)
            else:
                log.warning("full-size image not found (%s), using the chat preview",
                            full.get("err", "no answer"))
            return await self._download(tab, att, "image")
        finally:
            await self._close_viewer(tab)

    _VIEWER_CLOSE_CHECKS = 8
    _VIEWER_CLOSE_PAUSE = 0.15

    async def _close_viewer(self, tab: Tab) -> None:
        """Close muse.ai's image viewer; retire the tab if it stays open.

        A viewer left open covers the composer, and the tab's next request then fails with "send
        button not found" (2026-12-17). The synthetic Escape of CLOSE_VIEWER is ignored by the
        viewer, so a real key press follows.
        """
        try:
            if await tab.session.evaluate(dom.CLOSE_VIEWER):
                await self._escape(tab)
                # The viewer fades out: give it a moment before calling it stuck.
                for _ in range(self._VIEWER_CLOSE_CHECKS):
                    if not await tab.session.evaluate(dom.OPEN_DIALOGS):
                        break
                    await asyncio.sleep(self._VIEWER_CLOSE_PAUSE)
                else:
                    tab.stale = True
        except Exception:  # noqa: BLE001 - retiring the tab is the safe fallback
            tab.stale = True
        if tab.stale:
            log.warning("image viewer stayed open on a tab of %s; retiring it", tab.account_id)

    async def _generate(self, account: Account, prompt: str, images: list[InputImage],
                        kind: str, timeout: float, on_progress: ProgressCallback | None,
                        cancel: asyncio.Event | None, on_question: Any = None) -> MediaResult:
        # Media always starts a fresh thread, so keep tabs holding a chat (or a warm
        # thread) for chats.
        tab = await self._checkout(account, prefer=lambda t: not t.has_state and not t.warm)
        try:
            base = await self._prepare(tab, prompt, images)
            for attempt in (1, 2):
                att = await self._wait_media(tab, base, kind, timeout, on_progress, cancel,
                                             on_question)
                if kind == "image":
                    result = await self._download_full_image(tab, att)
                elif att.get("poster"):
                    result = await self._download_viewer_video(tab, att)
                else:
                    result = await self._download(tab, att, kind)
                digest = hashlib.sha256(result.data).hexdigest()
                if not self._delivered.seen(digest):
                    self._delivered.add(digest)
                    return result
                log.warning("%s: muse.ai returned a file it had already delivered (sha256 %s), "
                            "attempt %d", kind, digest[:12], attempt)
                if attempt == 2:
                    break
                base = await self._state(tab)
                await self._send(tab, self._REUSED_NUDGE.format(kind=kind))
            raise UpstreamError(f"muse.ai returned a {kind} it had already delivered for an earlier "
                                "request, also after being asked for a new one",
                                code="upstream_reused_media")
        except CDPError as exc:
            await self._close_tab(tab)
            message = f"browser error: {exc}"
            raise UpstreamError(message) from exc
        finally:
            await self._checkin(tab)

    async def generate_image(self, account: Account, req: ImageRequest) -> list[MediaResult]:
        prompt = self._media_prompt(req.prompt, "image", req.size)
        results: list[MediaResult] = []
        for _ in range(max(1, req.n)):
            r = await self._generate(account, prompt, req.reference_images, "image",
                                     req.timeout, req.on_progress, req.cancel,
                                     req.on_question)
            r.revised_prompt = req.prompt
            results.append(r)
        return results

    async def generate_video(self, account: Account, req: VideoRequest) -> MediaResult:
        prompt = self._media_prompt(req.prompt, "video", req.size, req.duration)
        refs = list(req.reference_images)
        if req.first_frame and refs:
            # Name each attachment's role, or muse.ai may open on a reference sheet.
            prompt = (
                f"{len(refs) + 1} images are attached. Animate the FIRST attached image into a "
                "video: use it exactly as the first frame, keep its composition, subjects, "
                "colours and style, and continue the motion from it. The other "
                f"{len(refs)} attached image(s) are appearance references only (character "
                "faces, hair, outfits and the setting): keep every character looking like "
                "them for the whole video, but never show them as frames, cuts or "
                f"split screens. {prompt}"
            )
        elif req.first_frame:
            # Without an explicit instruction muse.ai treats the attachment as loose
            # context and renders plain text-to-video.
            prompt = (
                "Animate the attached image into a video. Use the attached image exactly as "
                "the first frame: keep its composition, subjects, colours and style, and "
                f"continue the motion from it. {prompt}"
            )
        elif refs:
            prompt = (
                "The attached image(s) are appearance references only (character faces, hair, "
                "outfits and the setting): keep every character looking like them for the whole "
                "video, but do not copy their composition and never show them as frames. "
                f"{prompt}"
            )
        images = ([req.first_frame] if req.first_frame else []) + refs
        return await self._generate(account, prompt, images, "video", req.timeout,
                                    req.on_progress, req.cancel, req.on_question)

    # ------------------------------------------------------------ session
    def _live_tabs(self, account: Account) -> list[Tab]:
        """Tabs of ``account`` that are still open and not stale."""
        return [t for t in self._tabs.get(account.id, [])
                if not (t.closed or t.stale or t.session.closed)]

    def _retire_tabs(self, account: Account) -> list[Tab]:
        """Mark every tab stale and return the idle ones for immediate close."""
        tabs = self._tabs.get(account.id, [])
        idle: list[Tab] = []
        for tab in tabs:
            tab.stale = True
            if not tab.busy:
                idle.append(tab)
        return idle

    async def renew_session(self, account: Account) -> SessionInfo:
        info = await muse.renew_session(account.cookies)
        # Cookies live in the account's browser context, so writing the rotated ones
        # through any open tab updates every tab and keeps hot and warm pages alive.
        async with self._tab_cond:
            live = self._live_tabs(account)
        if live:
            rotated = account.model_copy(update={
                "cookies": {**account.cookies, **info.cookies},
                "cookie_expires": {**account.cookie_expires, **info.cookie_expires},
            })
            with contextlib.suppress(CDPError, TimeoutError):
                await self._set_cookies(live[0].session, rotated)
                return info
        # Otherwise retire the account's tabs so new ones load the rotated cookies; a
        # tab in the middle of a request is closed when it is checked back in.
        async with self._tab_cond:
            idle = self._retire_tabs(account)
        for tab in idle:
            await self._close_tab(tab)
        return info

    # ------------------------------------------------------------ quota
    _QUOTA_CLICK_TIMEOUT = 8.0
    _QUOTA_READ_TIMEOUT = 12.0
    _ESCAPE_PAUSE = 0.1
    """Lets the UI finish closing before the next key or click."""

    def forget_quota(self, account_id: str) -> None:
        """Drop the cached snapshot so the next ``quota`` call reads the page again."""
        self._quota_cache.pop(account_id, None)

    def _cached_quota(self, account_id: str) -> dict[str, Any] | None:
        hit = self._quota_cache.get(account_id)
        if hit and time.time() - hit["fetched_at"] < quota_cache_seconds():
            return dict(hit)
        return None

    async def quota(self, account: Account) -> dict[str, Any]:
        """Read Settings -> Usage on an idle tab of ``account``.

        Returns ``plan``, ``weekly_used_pct``, ``resets_at``, ``extra_left``, ``found``,
        ``source`` ("browser") and ``fetched_at``. Cached per account for
        ``MUSE2API_QUOTA_CACHE_S`` (30 min) so the dashboard cannot hammer muse.ai;
        ``forget_quota`` bypasses it. Raises ``AccountBusy`` rather than touch a tab
        that is serving a request."""
        if hit := self._cached_quota(account.id):
            return hit
        async with self._quota_locks.setdefault(account.id, asyncio.Lock()):
            if hit := self._cached_quota(account.id):
                return hit
            tab = await self._checkout_idle(account)
            try:
                parsed = await self._read_quota(tab)
            except CDPError as exc:
                await self._close_tab(tab)
                message = f"browser error: {exc}"
                raise UpstreamError(message) from exc
            finally:
                await self._checkin(tab)
            snapshot = {**parsed, "source": "browser", "fetched_at": time.time()}
            self._quota_cache[account.id] = snapshot
            return dict(snapshot)

    def _idle_tabs(self, tabs: list[Tab]) -> list[Tab]:
        """Tabs that are free for checkout."""
        return [t for t in tabs if not (t.busy or t.stale or t.session.closed)]

    @staticmethod
    def _first_free_idle(idle: list[Tab]) -> Tab:
        """Prefer a tab without a conversation; the dialog does not navigate anyway."""
        return next((t for t in idle if not t.has_state), idle[0])

    def _all_busy(self, tabs: list[Tab], account: Account) -> bool:
        """Every tab is serving or opening; a quota read must not take one over."""
        return any(t.busy for t in tabs) or bool(self._opening.get(account.id))

    async def _checkout_idle(self, account: Account) -> Tab:
        """An idle tab of ``account`` without waiting; a fresh tab only when the account
        has none open or opening. Raises ``AccountBusy`` when every tab is in use."""
        async with self._tab_cond:
            tabs = [t for t in self._tabs.get(account.id, []) if not t.closed]
            idle = self._idle_tabs(tabs)
            if idle:
                tab = self._first_free_idle(idle)
                tab.busy = True
                return tab
            if self._all_busy(tabs, account):
                message = (
                    f"account '{account.id}' is serving a request; "
                    "try the quota again when it is idle"
                )
                raise AccountBusy(message)
        return await self._checkout(account, prefer=lambda t: not t.has_state)

    async def _click_js(self, tab: Tab, expr: str) -> bool:
        """Click the centre of the element ``expr`` locates, waiting for it to appear."""
        deadline = time.monotonic() + self._QUOTA_CLICK_TIMEOUT
        while True:
            pt = await tab.session.evaluate(expr)
            if isinstance(pt, dict) and "x" in pt and "y" in pt:
                for kind in ("mousePressed", "mouseReleased"):
                    await tab.session.send("Input.dispatchMouseEvent", {
                        "type": kind, "x": pt["x"], "y": pt["y"], "button": "left",
                        "clickCount": 1})
                return True
            if time.monotonic() >= deadline:
                return False
            await asyncio.sleep(0.15)

    async def _escape(self, tab: Tab) -> None:
        for _ in range(2):
            for kind in ("keyDown", "keyUp"):
                await tab.session.send("Input.dispatchKeyEvent", {
                    "type": kind, "key": "Escape", "code": "Escape",
                    "windowsVirtualKeyCode": 27, "nativeVirtualKeyCode": 27})
            await asyncio.sleep(self._ESCAPE_PAUSE)

    async def _poll_quota_dialog(self, tab: Tab) -> dict[str, Any]:
        """Poll the open settings dialog until it shows a usage percentage or times out."""
        deadline = time.monotonic() + self._QUOTA_READ_TIMEOUT
        while True:
            parsed = dom.parse_usage_text(await tab.session.evaluate(dom.QUOTA_DIALOG_TEXT))
            if parsed["found"] or time.monotonic() >= deadline:
                return parsed
            await asyncio.sleep(0.2)

    async def _close_settings_dialog(self, tab: Tab) -> None:
        """Close the settings dialog; retire the tab if it will not close."""
        try:
            await self._escape(tab)
            if await tab.session.evaluate(dom.QUOTA_DIALOG_TEXT):
                tab.stale = True
        except Exception:  # noqa: BLE001 - retiring the tab is the safe fallback
            tab.stale = True
        if tab.stale:
            log.warning("settings dialog stayed open on a tab of %s; retiring it",
                        tab.account_id)

    async def _read_quota(self, tab: Tab) -> dict[str, Any]:
        page: dict[str, Any] = await tab.session.evaluate(dom.PAGE_STATE) or {}
        if not page.get("hasInput"):  # a fresh tab is still on about:blank
            await self._new_thread(tab)
        await self._escape(tab)  # a menu left open would swallow the first click
        try:
            if not await self._click_js(tab, dom.QUOTA_SETTINGS_ENTRY):
                return {**dom.parse_usage_text(""), "error": "settings entry not found"}
            if not await self._click_js(tab, dom.QUOTA_MENU_ITEM):
                return {**dom.parse_usage_text(""), "error": "settings menu item not found"}
            return await self._poll_quota_dialog(tab)
        finally:
            # Never hand a tab back with the dialog open: close it, and retire the
            # tab when that did not work.
            await self._close_settings_dialog(tab)
