"""Blind review sheets for the skill A/B test.

For every shot, each arm's take gets a random code. Five frames per take (0, 1.25, 2.5, 3.75 s and the
last frame) are tiled into one strip per take: blind/<shot>/<code>.jpg. Seam strips for the chained cuts
(previous take's last frame | next take's frame 0) are written as blind/seam-<shot>/<code>.jpg.
The key (code -> arm) goes to blind_key.json, which the reviewer must not read.

    python blind.py takes.json     # takes.json: {"A": {"1.1": "/path/take.mp4", ...}, "B": {...}, "C": {...}}
"""

from __future__ import annotations

import json
import random
import subprocess
import sys
from pathlib import Path

ABTEST = Path(__file__).resolve().parent
OUT = ABTEST / "blind"
CHAINS = {"1.2": "1.1", "2.2": "2.1"}


def _duration(video: str) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video],
                         capture_output=True, text=True, check=True)
    return float(out.stdout.strip())


def _strip(video: str, dest: Path) -> None:
    dur = _duration(video)
    times = [0.0, dur * 0.25, dur * 0.5, dur * 0.75, max(dur - 0.05, 0.0)]
    inputs: list[str] = []
    for t in times:
        inputs += ["-ss", f"{t:.3f}", "-i", video]
    scales = "".join(f"[{i}:v]scale=480:-2,setsar=1[v{i}];" for i in range(5))
    graph = scales + "".join(f"[v{i}]" for i in range(5)) + "hstack=inputs=5"
    subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", graph, "-frames:v", "1", str(dest)],
                   check=True)


def _seam(prev_video: str, next_video: str, dest: Path) -> None:
    dur = _duration(prev_video)
    graph = "[0:v]scale=640:-2,setsar=1[a];[1:v]scale=640:-2,setsar=1[b];[a][b]hstack=inputs=2"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{max(dur - 0.05, 0):.3f}", "-i", prev_video,
                    "-i", next_video, "-filter_complex", graph, "-frames:v", "1", str(dest)], check=True)


def main() -> None:
    takes: dict[str, dict[str, str]] = json.loads(Path(sys.argv[1]).read_text())
    rng = random.Random(20261205)
    key: dict[str, dict[str, str]] = {}
    shots = sorted({s for arm in takes.values() for s in arm})
    for shot in shots:
        arms = [a for a in takes if shot in takes[a]]
        codes = rng.sample(["K", "M", "P", "R", "T", "W"], len(arms))
        key[shot] = {}
        (OUT / shot).mkdir(parents=True, exist_ok=True)
        for arm, code in zip(arms, codes):
            key[shot][code] = arm
            _strip(takes[arm][shot], OUT / shot / f"{code}.jpg")
            if shot in CHAINS and CHAINS[shot] in takes[arm]:
                (OUT / f"seam-{shot}").mkdir(parents=True, exist_ok=True)
                _seam(takes[arm][CHAINS[shot]], takes[arm][shot], OUT / f"seam-{shot}" / f"{code}.jpg")
    (ABTEST / "blind_key.json").write_text(json.dumps(key, indent=1))
    print("sheets:", sorted(str(p.relative_to(ABTEST)) for p in OUT.rglob("*.jpg")))


if __name__ == "__main__":
    main()
