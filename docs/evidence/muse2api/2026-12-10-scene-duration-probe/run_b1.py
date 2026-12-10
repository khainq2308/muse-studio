"""B1 probe: one muse-video generation per scene (15 s) and per film (30 s) through the local
muse2api gateway. Sends a first frame plus character sheets, downloads the take, records the
actual duration. A job whose result.json says succeeded is skipped. Key read from
apps/muse2api/data/api_key, never printed."""

import base64
import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

REPO = Path("/Users/khainq/NAL/Vibe Coding/muse-studio")
MEDIA = REPO / "apps/orchestrator/storage/media"
HERE = Path(__file__).resolve().parent
GW = "http://127.0.0.1:18610"
AKIRA = MEDIA / "proj_0a82330f0b/generated/f5e32cd14e80c6ce_d01a7158.webp"
HANA = MEDIA / "proj_0a82330f0b/generated/424988a726d420e4_f7bbb71a.webp"
FF11 = MEDIA / "proj_0a82330f0b/generated/3bfe641f6d83a48e_2d36bd47.webp"
FF21 = MEDIA / "proj_0a82330f0b/generated/eab088b9141a37fe_1e88f7c2.webp"
JOBS = [
    ("S1", 15, FF11, [AKIRA]),
    ("S2", 15, FF21, [AKIRA, HANA]),
    ("S12", 30, FF11, [AKIRA, HANA]),
    ("S12b", 30, None, [FF11, AKIRA, HANA]),
]
TERMINAL = {"succeeded", "failed", "cancelled", "canceled", "needs_input"}


def key():
    return (REPO / "apps/muse2api/data/api_key").read_text().strip()


def http(method, url, body=None, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", f"Bearer {key()}")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=180) as r:
        p = r.read()
    return p if raw else json.loads(p)


def durl(p):
    h = p.read_bytes()[:16]
    mime = (
        "image/png"
        if h.startswith(b"\x89PNG")
        else "image/jpeg"
        if h[:3] == b"\xff\xd8\xff"
        else "image/webp"
    )
    return f"data:{mime};base64,{base64.b64encode(p.read_bytes()).decode()}"


def probe(v):
    o = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration:stream=codec_type,width,height,r_frame_rate",
            "-of",
            "json",
            str(v),
        ],
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    ).stdout
    return json.loads(o)


for name, dur, ff, refs in JOBS:
    if len(sys.argv) > 1 and name not in sys.argv[1:]:
        continue
    out = HERE / "out" / name
    out.mkdir(parents=True, exist_ok=True)
    rf = out / "result.json"
    if rf.exists() and json.loads(rf.read_text()).get("status") == "succeeded":
        print(name, "skipped", flush=True)
        continue
    prompt = (HERE / "prompts" / f"{name}.txt").read_text().strip()
    body = {
        "model": "muse-video",
        "prompt": prompt,
        "duration": dur,
        "size": "16:9",
        "reference_images": [durl(p) for p in refs],
    }
    if ff:
        body["image"] = durl(ff)
    t0 = time.time()
    task = http("POST", f"{GW}/v1/videos", body)
    tid = task["id"]
    print(name, "submitted", tid, flush=True)
    while task.get("status") not in TERMINAL and time.time() - t0 < 45 * 60:
        time.sleep(15)
        task = http("GET", f"{GW}/v1/videos/{tid}")
    rec = {
        "job": name,
        "requested_s": dur,
        "task_id": tid,
        "status": task.get("status"),
        "error": task.get("error"),
        "question": task.get("question"),
        "elapsed_s": round(time.time() - t0),
    }
    if task.get("status") == "succeeded":
        v = out / "take.mp4"
        v.write_bytes(http("GET", task["result"]["url"], raw=True))
        rec["probe"] = probe(v)
    rf.write_text(json.dumps(rec, ensure_ascii=False, indent=2))
    print(
        name,
        rec["status"],
        rec.get("probe", {}).get("format", {}).get("duration"),
        rec["elapsed_s"],
        "s",
        flush=True,
    )
