"""Run arm B/C takes of the skill A/B test straight against the local muse2api gateway.

Each job sends the same request shape MuseStudio sends (model muse-video, size 16:9, duration 5,
the two character reference sheets, and optionally a first frame), waits for the result, downloads
the clip, extracts frame 0 and the last frames, and scores the seam against the first frame with
MuseStudio's own seam check. Results land in abtest/out/<arm>/<shot>/. A job whose result.json says
succeeded is skipped, so a re-run never pays twice.

    cd apps/orchestrator && .venv/bin/python <scratch>/abtest/run_arm.py jobs.json
jobs.json: [{"arm": "B", "shot": "1.1", "prompt": "prompts/B/1.1.txt", "first_frame": null}, ...]
Paths in jobs.json are relative to abtest/. The gateway key is read from apps/muse2api/data/api_key
and never printed.
"""

from __future__ import annotations

import asyncio
import base64
import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

REPO = Path("/Users/khainq/NAL/Vibe Coding/muse-studio")
ORCH = REPO / "apps/orchestrator"
sys.path.insert(0, str(ORCH))
from muse_orchestrator.services.seam_check import measure_seam, seam_verdict  # noqa: E402

ABTEST = Path(__file__).resolve().parent
GATEWAY = "http://127.0.0.1:18610"
MEDIA = ORCH / "storage/media"
REFS = [  # AKIRA_SENO, then HANA_KIRISHIMA (proj_5cc59d078f story bible)
    MEDIA / "proj_5cc59d078f/51/5116bc3aee8d_3e340efe_5116bc3aee8dfa12_9fba2c81.webp",
    MEDIA / "proj_5cc59d078f/0a/0ac5601659c0_e76c5fdc_0ac5601659c06dbd_b0f37025.webp",
]
TERMINAL = {"succeeded", "failed", "cancelled", "canceled", "needs_input"}


def _key() -> str:
    return (REPO / "apps/muse2api/data/api_key").read_text().strip()


def _http(method: str, url: str, body: dict | None = None, raw: bool = False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", f"Bearer {_key()}")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=120) as resp:
        payload = resp.read()
    return payload if raw else json.loads(payload)


def _data_url(path: Path) -> str:
    head = path.read_bytes()[:16]
    if head.startswith(b"\x89PNG"):
        mime = "image/png"
    elif head[:3] == b"\xff\xd8\xff":
        mime = "image/jpeg"
    elif head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        mime = "image/webp"
    else:
        raise ValueError(f"unknown image type: {path}")
    return f"data:{mime};base64,{base64.b64encode(path.read_bytes()).decode()}"


def _frame_count(video: Path) -> int:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
         "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", str(video)],
        capture_output=True, text=True, check=True, timeout=120)
    return int(out.stdout.strip().split(",")[0])


def _frame(video: Path, index: int, dest: Path) -> None:
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-i", str(video), "-vf", f"select=eq(n\\,{index})",
         "-fps_mode", "passthrough", "-frames:v", "1", "-update", "1", str(dest)],
        check=True, timeout=120)


def run_job(job: dict) -> dict:
    arm, shot = job["arm"], job["shot"]
    out = ABTEST / "out" / arm / shot
    out.mkdir(parents=True, exist_ok=True)
    result_file = out / "result.json"
    if result_file.exists() and json.loads(result_file.read_text()).get("status") == "succeeded":
        print(f"{arm} {shot}: already succeeded, skipped", flush=True)
        return json.loads(result_file.read_text())

    prompt = (ABTEST / job["prompt"]).read_text(encoding="utf-8").strip()
    if "<<SEAM_ANCHOR>>" in prompt:
        raise ValueError(f"{arm} {shot}: seam anchor placeholder not filled")
    first_frame = ABTEST / job["first_frame"] if job.get("first_frame") else None
    body: dict = {"model": "muse-video", "prompt": prompt, "duration": 5, "size": "16:9",
                  "reference_images": [_data_url(p) for p in REFS]}
    if first_frame:
        body["image"] = _data_url(first_frame)
    (out / "prompt.txt").write_text(prompt, encoding="utf-8")

    started = time.time()
    task = _http("POST", f"{GATEWAY}/v1/videos", body)
    task_id = task["id"]
    print(f"{arm} {shot}: submitted {task_id}", flush=True)
    while task.get("status") not in TERMINAL:
        if time.time() - started > 20 * 60:
            break
        time.sleep(10)
        task = _http("GET", f"{GATEWAY}/v1/videos/{task_id}")
    record = {"arm": arm, "shot": shot, "task_id": task_id, "status": task.get("status"),
              "error": task.get("error"), "question": task.get("question"),
              "elapsed_s": round(time.time() - started), "prompt_chars": len(prompt),
              "first_frame": job.get("first_frame"), "seam": None, "verdict": None}
    if task.get("status") == "succeeded":
        video = out / "take.mp4"
        video.write_bytes(_http("GET", task["result"]["url"], raw=True))
        n = _frame_count(video)
        record["frames"] = n
        record["size"] = [task["result"].get("width"), task["result"].get("height")]
        _frame(video, 0, out / "frame0.png")
        for back, name in ((1, "tail-1.png"), (2, "tail-2.png"), (3, "tail-3.png")):
            _frame(video, n - back, out / name)
        if first_frame:
            score = asyncio.run(measure_seam(first_frame, out / "frame0.png"))
            record["seam"] = None if score is None else round(score, 3)
            verdict = seam_verdict(score)
            record["verdict"] = None if verdict is None else str(getattr(verdict, "value", verdict))
    result_file.write_text(json.dumps(record, ensure_ascii=False, indent=2))
    print(f"{arm} {shot}: {record['status']} seam={record['seam']} {record['verdict']} "
          f"({record['elapsed_s']}s)", flush=True)
    return record


def main() -> None:
    jobs = json.loads(Path(sys.argv[1]).read_text())
    for job in jobs:
        try:
            run_job(job)
        except Exception as exc:  # keep going; the failure is recorded for the report
            print(f"{job['arm']} {job['shot']}: ERROR {type(exc).__name__}: {exc}", flush=True)


if __name__ == "__main__":
    main()
