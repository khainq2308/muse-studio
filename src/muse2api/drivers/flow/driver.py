"""Google Flow image driver: drives flow.google.com in a Chrome the operator signed in to.

Images only (the ``flow-*`` image models); chat and video stay with the muse.ai driver. One
request at a time on one Flow project: reload the project (an empty composer), set Image, the
aspect ratio, the model and one output, upload the reference images and add them to the prompt
in order, type the prompt, click Generate with a real mouse event (a scripted click is ignored),
wait for the new tile and fetch its original file with the page's session.

Steps observed on 2026-10-31 (probe in MuseStudio docs/evidence/muse2api/2026-10-31-flow-probe):
image models cost 0 credits on a Pro plan; the result is a 1376x768 JPEG for 16:9 at ``=s0``.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import shutil
import tempfile
import time
import urllib.request
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from ...accounts.model import Account
from ...errors import FeatureNotImplemented, InvalidRequest, UpstreamError, UpstreamTimeout
from ..base import (
    ChatRequest,
    DriverCapabilities,
    ImageRequest,
    InputImage,
    MediaResult,
    MuseDriver,
)
from ..browser.cdp import CDPError, CDPSession
from .settings import FlowSettings

log = logging.getLogger(__name__)

# Public model id -> the label of Flow's model menu.
FLOW_MODELS = {"flow-image": "Nano Banana 2.1", "flow-image-pro": "Nano Banana Pro"}
ASPECTS = ("16:9", "4:3", "1:1", "3:4", "9:16")
MAX_REFERENCES = 10
_EXT = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}
_TILE = "Tile displaying a user's image"


def aspect_of(size: str | None) -> str:
    """Flow's aspect button for a request size: a ratio, an OpenAI ``WxH`` size, or 16:9."""
    if size in ASPECTS:
        return size
    if size and "x" in size:
        try:
            w, h = (int(v) for v in size.lower().split("x"))
        except ValueError:
            return "16:9"
        ratio = w / h
        return min(ASPECTS, key=lambda a: abs(ratio - int(a.split(":")[0]) / int(a.split(":")[1])))
    return "16:9"


def _js(template: str, **values: Any) -> str:
    for key, value in values.items():
        template = template.replace(f"${key}", json.dumps(value))
    return template


_BUTTON_RECT = """(() => {
  const b = [...document.querySelectorAll('button')].find(b =>
      b.getAttribute('aria-label') == $label || b.innerText.replace(/\\s+/g, ' ').trim() == $label);
  if (!b || b.disabled) return null;
  const r = b.getBoundingClientRect();
  return [r.x + r.width / 2, r.y + r.height / 2];
})()"""

_SETTINGS = """(async () => {
  const s = ms => new Promise(r => setTimeout(r, ms));
  const btn = f => [...document.querySelectorAll('button')].find(f);
  const text = b => b.innerText.replace(/\\s+/g, ' ').trim();
  btn(b => b.getAttribute('aria-label') == 'Settings trigger').click(); await s(700);
  btn(b => /\\bImage$/.test(text(b))).click(); await s(300);
  btn(b => text(b).endsWith($aspect)).click(); await s(300);
  const family = btn(b => b.getAttribute('aria-label') == 'Select model family');
  if (!text(family).includes($model)) {
    family.click(); await s(700);
    const option = [...document.querySelectorAll('[role=option],[role=menuitem],mat-option')]
        .find(o => o.innerText.includes($model));
    if (!option) return 'no model ' + $model;
    option.click(); await s(500);
  }
  btn(b => text(b) == 'x1').click(); await s(300);
  return btn(b => b.getAttribute('aria-label') == 'Settings trigger').innerText.replace(/\\s+/g, ' ');
})()"""

# The picker lists uploads by file name; the smallest element showing the name is the row.
_PICK = """(() => {
  const rows = [...document.querySelectorAll('*')].filter(e => e.offsetParent &&
      (e.innerText || '').trim().startsWith($name));
  if (!rows.length) return false;
  rows.sort((a, b) => a.innerText.length - b.innerText.length);
  rows[0].click();
  return true;
})()"""

_OPEN_PICKER = ("[...document.querySelectorAll('button')].find(b => "
                "b.getAttribute('aria-label') == 'Add ingredients to the prompt box').click()")

# The grid puts the newest item first and loads only the tiles in view, so "a tile not seen before"
# can be an old image scrolled into view (Conan's face sheet came back as an earlier image,
# 2026-10-31) or a late upload (Yuka's reference came back as the style image). The result is the
# first tile once the render's percentage is gone, if it is neither the first tile before the click
# nor a reference in the prompt box. Tiles are compared without their size suffix ("=s1600-rw").
_TILES = (f"[...document.querySelectorAll('img')].filter(i => i.alt == {json.dumps(_TILE)})"
          ".map(i => i.src.split('=')[0])")

_RESULT = """(() => {
  const key = src => src.split('=')[0];
  const old = new Set([...$before.slice(0, 1), ...[...document.querySelectorAll('img[alt="Ingredient image"]')]
      .map(i => key(i.src))]);
  const first = [...document.querySelectorAll('img')].find(i => i.alt == $tile);
  const fresh = first && !old.has(key(first.src)) && first.complete && first.naturalWidth > 0 ? first : null;
  const percent = (document.body.innerText.match(/\\b(\\d{1,3})%/) || [])[1];
  const failed = [...document.querySelectorAll('*')].find(e => e.offsetParent && e.children.length == 0 &&
      /(couldn.t generate|failed to generate|something went wrong|violat|policy|try a different prompt)/i
        .test(e.innerText || ''));
  return {src: fresh ? fresh.src : null, percent: percent ? +percent : null,
          failed: failed ? failed.innerText.trim().slice(0, 300) : null};
})()"""

_FETCH = """(async () => {
  const r = await fetch($url, {credentials: 'include'});
  if (!r.ok) return {status: r.status};
  const bytes = new Uint8Array(await r.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  return {status: r.status, type: r.headers.get('content-type'), data: btoa(s)};
})()"""


class FlowDriver(MuseDriver):
    name = "flow"
    requires_account = False
    capabilities = DriverCapabilities(image=True)

    def __init__(self, settings: FlowSettings) -> None:
        self.settings = settings
        self._lock = asyncio.Lock()
        self._session: CDPSession | None = None
        self._project_url: str | None = None

    async def shutdown(self) -> None:
        if self._session:
            await self._session.close()
            self._session = None

    async def health(self) -> dict[str, Any]:
        try:
            await asyncio.to_thread(self._targets)
            return {"driver": self.name, "ok": True}
        except OSError as exc:
            return {"driver": self.name, "ok": False, "error": f"Flow browser not reachable: {exc}"}

    async def chat_stream(self, account: Account, req: ChatRequest) -> AsyncIterator[str]:
        raise FeatureNotImplemented("the Flow driver generates images only")
        yield ""  # pragma: no cover - makes this an async generator

    async def generate_image(self, account: Account, req: ImageRequest) -> list[MediaResult]:
        label = FLOW_MODELS.get(req.model)
        if label is None:
            raise InvalidRequest(f"model '{req.model}' is not a Flow model")
        if len(req.reference_images) > MAX_REFERENCES:
            raise InvalidRequest(f"at most {MAX_REFERENCES} reference images are supported by Flow")
        results = []
        async with self._lock:
            for _ in range(max(1, req.n)):
                results.append(await self._one(req, label))
        return results

    # ------------------------------------------------------------------ browser
    def _targets(self) -> list[dict]:
        url = f"http://127.0.0.1:{self.settings.cdp_port}/json"
        with urllib.request.urlopen(url, timeout=5) as resp:  # noqa: S310 - local debugging port
            return json.load(resp)

    async def _page(self) -> CDPSession:
        if self._session and not self._session.closed:
            return self._session
        try:
            targets = await asyncio.to_thread(self._targets)
        except OSError as exc:
            raise UpstreamError(f"Flow browser not reachable on port {self.settings.cdp_port}: {exc}") from exc
        site = self.settings.site_url.rstrip("/")
        pages = [t for t in targets if t.get("type") == "page" and t.get("url", "").startswith(site)]
        if not pages:
            raise UpstreamError(f"no {site} tab in the Flow browser; open Flow there and sign in")
        self._session = await CDPSession.connect(pages[0]["webSocketDebuggerUrl"])
        await self._session.send("Page.enable")
        await self._session.send("DOM.enable")
        return self._session

    async def _wait(self, s: CDPSession, expression: str, what: str, timeout: float | None = None) -> Any:
        deadline = time.monotonic() + (timeout or self.settings.step_timeout)
        while time.monotonic() < deadline:
            value = await s.evaluate(expression, await_promise=True)
            if value:
                return value
            await asyncio.sleep(0.5)
        raise UpstreamError(f"Flow page: {what} did not happen in time")

    async def _click(self, s: CDPSession, label: str) -> None:
        """A real mouse click: Flow ignores a scripted click on Generate."""
        point = await self._wait(s, _js(_BUTTON_RECT, label=label), f"button '{label}' ready")
        x, y = point
        for kind in ("mouseMoved", "mousePressed", "mouseReleased"):
            await s.send("Input.dispatchMouseEvent", {"type": kind, "x": x, "y": y, "button": "left", "clickCount": 1})

    async def _open_project(self, s: CDPSession) -> None:
        """Reload the project (it empties the composer) or create one the first time."""
        current = await s.evaluate("location.href")
        if self._project_url is None and "/project/" in current:
            self._project_url = current.split("?")[0]
        if self._project_url:
            await s.send("Page.navigate", {"url": self._project_url})
        else:
            await s.send("Page.navigate", {"url": self.settings.site_url})
            await self._wait(s, "!!document.querySelector('button.new-project-button')", "the project list")
            await s.evaluate("document.querySelector('button.new-project-button').click()")
            self._project_url = (await self._wait(
                s, "location.href.includes('/project/') && location.href", "a new project")).split("?")[0]
            log.info("Flow project %s", self._project_url)
        await asyncio.sleep(1.0)
        await self._wait(s, "!!document.querySelector('[contenteditable=true]')", "the prompt box")

    async def _attach(self, s: CDPSession, images: list[InputImage]) -> None:
        if not images:
            return
        tmp = Path(tempfile.mkdtemp(prefix="muse2api-flow-"))
        try:
            stem = f"ref_{uuid.uuid4().hex[:8]}"
            names = []
            for i, image in enumerate(images, 1):
                name = f"{stem}_{i}{_EXT.get(image.mime, '.png')}"
                (tmp / name).write_bytes(image.data)
                names.append(name)
            # The upload input is created by "Upload media" in the ingredients picker. A scripted
            # click creates it without opening the system file dialog (no user activation).
            await s.evaluate(_OPEN_PICKER)
            await self._wait(s, "(() => { const b=[...document.querySelectorAll('button')]"
                                ".find(b => /Upload media/.test(b.innerText)); if (!b) return false; "
                                "b.click(); return true; })()", "the Upload media button")
            await self._wait(s, "!!document.querySelector('input[type=file]')", "the upload input")
            root = (await s.send("DOM.getDocument", {"depth": -1, "pierce": True}))["root"]["nodeId"]
            node = (await s.send("DOM.querySelector", {"nodeId": root, "selector": "input[type=file]"}))["nodeId"]
            if not node:
                raise UpstreamError("Flow page: no file input for uploads")
            await s.send("DOM.setFileInputFiles", {"nodeId": node, "files": [str(tmp / n) for n in names]})
            for count, name in enumerate(names, 1):
                # The picker shows the uploads once they are stored; open it again after each add.
                if not await s.evaluate(_js(_PICK, name=name)):
                    if not await s.evaluate("[...document.querySelectorAll('button')]"
                                            ".some(b => /Upload media/.test(b.innerText))"):
                        await s.evaluate(_OPEN_PICKER)
                    await self._wait(s, _js(_PICK, name=name), f"upload {name} listed", 60)
                # A click right after the row is picked can be lost: retry until the prompt box
                # shows one more reference.
                added = f"document.querySelectorAll('img[alt=\"Ingredient image\"]').length >= {count}"
                for _attempt in range(4):
                    await asyncio.sleep(1.0)
                    await s.evaluate("(() => { const b=[...document.querySelectorAll('button')]"
                                     ".find(b => /Add to prompt/.test(b.innerText)); if (b) b.click(); })()")
                    try:
                        await self._wait(s, added, f"reference {count} in the prompt box", 5)
                        break
                    except UpstreamError:
                        if not await s.evaluate(_js(_PICK, name=name)):
                            await s.evaluate(_OPEN_PICKER)
                            await self._wait(s, _js(_PICK, name=name), f"upload {name} listed")
                else:
                    raise UpstreamError(f"Flow page: reference {count} was not added to the prompt box")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    async def _one(self, req: ImageRequest, label: str) -> MediaResult:
        s = await self._page()
        try:
            await self._open_project(s)
            shown = await s.evaluate(_js(_SETTINGS, aspect=aspect_of(req.size), model=label), await_promise=True)
            if not isinstance(shown, str) or label not in shown or "x1" not in shown:
                raise UpstreamError(f"Flow settings not applied: {shown}")
            await s.send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape",
                                                    "windowsVirtualKeyCode": 27})
            await self._attach(s, req.reference_images)
            await s.evaluate("document.querySelector('[contenteditable=true]').focus()")
            prompt = " ".join(req.prompt.split())
            await s.send("Input.insertText", {"text": prompt})
            typed = await s.evaluate("document.querySelector('[contenteditable=true]').innerText.length")
            if not typed or typed < len(prompt) * 0.9:
                raise UpstreamError("Flow page: the prompt was not typed")
            before = await self._settled_tiles(s)
            await self._start(s)
            return await self._result(s, req, before)
        except CDPError as exc:
            await self.shutdown()
            raise UpstreamError(f"Flow browser error: {exc}") from exc

    async def _start(self, s: CDPSession) -> None:
        """Click Generate until a render shows its percentage: a click while the uploads are still
        being processed is ignored and leaves the prompt waiting (2026-10-31)."""
        running = "/\\b\\d{1,3}%/.test(document.body.innerText)"
        await self._wait(s, "[...document.querySelectorAll('img[alt=\"Ingredient image\"]')]"
                            ".every(i => i.complete && i.naturalWidth > 0)", "the references to load")
        await asyncio.sleep(3.0)
        for attempt in range(3):
            if attempt == 1:
                # The second try submits from the keyboard, in case the click was swallowed.
                await s.evaluate("document.querySelector('[contenteditable=true]').focus()")
                for kind in ("keyDown", "keyUp"):
                    await s.send("Input.dispatchKeyEvent", {"type": kind, "key": "Enter", "code": "Enter",
                                                            "windowsVirtualKeyCode": 13})
            else:
                await self._click(s, "Start generation")
            try:
                # A render can show its percentage only after ~15 s; clicking again sooner may
                # start a second one.
                await self._wait(s, running, "the render to start", 30)
                return
            except UpstreamError:
                log.info("Flow did not start the render; clicking Generate again")
        raise UpstreamError("Flow page: the render did not start after three clicks on Generate")

    async def _settled_tiles(self, s: CDPSession) -> list[str]:
        """The tiles once the uploads' tiles stopped appearing (the same list three times)."""
        last, same = None, 0
        deadline = time.monotonic() + self.settings.step_timeout
        while time.monotonic() < deadline:
            tiles = await s.evaluate(_TILES)
            same = same + 1 if tiles == last else 0
            if same >= 2:
                return tiles
            last = tiles
            await asyncio.sleep(1.0)
        return last or []

    async def _result(self, s: CDPSession, req: ImageRequest, before: list[str]) -> MediaResult:
        started = time.monotonic()
        progressed = False
        while True:
            if req.cancel and req.cancel.is_set():
                raise asyncio.CancelledError
            state = await s.evaluate(_js(_RESULT, before=before, tile=_TILE))
            progressed = progressed or state.get("percent") is not None
            # A render shows its percentage on the first tile until the image replaces it.
            if state.get("src") and progressed and state.get("percent") is None:
                break
            if state.get("failed"):
                err = UpstreamError(f"Flow did not generate the image: {state['failed']}")
                err.retryable = False
                raise err
            elapsed = time.monotonic() - started
            if req.on_progress:
                req.on_progress(min(95, state.get("percent") or int(elapsed / self.settings.image_timeout * 100)))
            if elapsed > self.settings.image_timeout:
                raise UpstreamTimeout(f"Flow gave no image after {elapsed:.0f}s")
            await asyncio.sleep(1.0)
        # "=s0" is the original file (a JPEG); the tile itself is a resized WebP.
        url = state["src"].rsplit("=", 1)[0] + "=s0" if "=" in state["src"] else state["src"]
        got = await s.evaluate(_js(_FETCH, url=url), await_promise=True, timeout=60)
        if not got or got.get("status") != 200 or not got.get("data"):
            raise UpstreamError(f"Flow image download failed (status {got and got.get('status')})")
        data = base64.b64decode(got["data"])
        mime = (got.get("type") or "image/jpeg").split(";")[0]
        return MediaResult(data=data, mime=mime, kind="image", revised_prompt=req.prompt)
