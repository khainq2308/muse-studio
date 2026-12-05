"""One muse-image generation through the gateway, then a read-only look at how muse.ai shows it.

Sends the shot 2.3 first-frame prompt of proj_5cc59d078f with both character references, the same shape
MuseStudio sends (size omitted unless --size is given). After the task finishes it reads, from the
gateway's muse.ai tab over CDP: every <img> with its natural size and source, the ancestors and buttons
around the generated image, and the resource-timing URLs (where the blob was fetched from).
Nothing on the page is clicked. The gateway key is read from apps/muse2api/data/api_key, never printed.

    .venv/bin/python probe_image.py OUT_DIR [--size 16:9]
"""

from __future__ import annotations

import asyncio
import base64
import json
import sqlite3
import sys
import time
import urllib.request
from pathlib import Path

from websockets.asyncio.client import connect

REPO = Path("/Users/khainq/NAL/Vibe Coding/muse-studio")
ORCH = REPO / "apps/orchestrator"
GATEWAY = "http://127.0.0.1:18610"
CDP = "http://127.0.0.1:19210"
REFS = [
    ORCH / "storage/media/proj_5cc59d078f/51/5116bc3aee8d_3e340efe_5116bc3aee8dfa12_9fba2c81.webp",
    ORCH / "storage/media/proj_5cc59d078f/0a/0ac5601659c0_e76c5fdc_0ac5601659c06dbd_b0f37025.webp",
]

DOM_JS = r"""(() => {
  const imgs = [...document.querySelectorAll('img')].filter(m => (m.naturalWidth || 0) > 200);
  const chain = el => { const out = []; let e = el; for (let i = 0; i < 6 && e; i++, e = e.parentElement) {
      out.push({tag: e.tagName, testid: e.getAttribute('data-testid') || '', role: e.getAttribute('role') || '',
                aria: e.getAttribute('aria-label') || '', cls: (e.className && e.className.toString().slice(0, 80)) || '',
                href: e.getAttribute('href') || ''}); } return out; };
  const near = el => { let e = el; for (let i = 0; i < 6 && e; i++) e = e.parentElement;
      if (!e) return [];
      return [...e.querySelectorAll('button, a, [role=button]')].slice(0, 20).map(b => ({tag: b.tagName,
          aria: b.getAttribute('aria-label') || '', text: (b.innerText || '').trim().slice(0, 40),
          href: b.getAttribute('href') || '', download: b.getAttribute('download')})); };
  const res = performance.getEntriesByType('resource').map(r => r.name)
      .filter(u => /image|img|media|file|attachment|blob|cdn|\.(png|jpe?g|webp)/i.test(u)).slice(-40);
  return {url: location.href,
          images: imgs.map(m => ({src: (m.currentSrc || m.src || '').slice(0, 200), nw: m.naturalWidth, nh: m.naturalHeight,
                                  cw: m.clientWidth, alt: m.alt || '', srcset: m.srcset || '', ancestors: chain(m), near: near(m)})),
          resources: res};
})()"""


def _key() -> str:
    return (REPO / "apps/muse2api/data/api_key").read_text().strip()


def _http(method: str, url: str, body: dict | None = None, raw: bool = False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", f"Bearer {_key()}")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=300) as resp:
        payload = resp.read()
    return payload if raw else json.loads(payload)


def _data_url(path: Path) -> str:
    return "data:image/webp;base64," + base64.b64encode(path.read_bytes()).decode()


async def _dom() -> dict:
    tabs = json.load(urllib.request.urlopen(f"{CDP}/json"))
    tab = [t for t in tabs if t["type"] == "page" and "muse.ai/thread" in t["url"]][0]
    async with connect(tab["webSocketDebuggerUrl"], max_size=2**25) as ws:
        await ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate",
                                  "params": {"expression": DOM_JS, "returnByValue": True}}))
        while True:
            msg = json.loads(await ws.recv())
            if msg.get("id") == 1:
                return msg["result"]["result"]["value"]


def main() -> None:
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    size = sys.argv[sys.argv.index("--size") + 1] if "--size" in sys.argv else None
    db = sqlite3.connect(ORCH / "musestudio_dev.db")
    prompt = db.execute("select prompt from reference_image_jobs where target_id='sht_b82fd8b340' "
                        "order by created_at desc limit 1").fetchone()[0]
    body = {"model": "muse-image", "prompt": prompt, "n": 1, "async": True,
            "image": [_data_url(p) for p in REFS]}
    if size:
        body["size"] = size
    task = _http("POST", f"{GATEWAY}/v1/images/generations", body)
    task_id = task.get("id") or task.get("task_id")
    print("submitted", task_id, "size", size, flush=True)
    started = time.time()
    while task.get("status") not in ("succeeded", "failed", "cancelled", "needs_input"):
        if time.time() - started > 15 * 60:
            break
        time.sleep(8)
        task = _http("GET", f"{GATEWAY}/v1/images/generations/{task_id}")
    record = {"task_id": task_id, "status": task.get("status"), "error": task.get("error"),
              "elapsed_s": round(time.time() - started), "size_sent": size}
    if task.get("status") == "succeeded":
        url = task["result"]["data"][0]["url"]
        data = _http("GET", url, raw=True)
        (out / ("image" + Path(url).suffix)).write_bytes(data)
        record["file"] = str(out / ("image" + Path(url).suffix))
        time.sleep(3)
        record["dom"] = asyncio.run(_dom())
    (out / "probe.json").write_text(json.dumps(record, ensure_ascii=False, indent=1))
    print(record["status"], record.get("file"), flush=True)


if __name__ == "__main__":
    main()
