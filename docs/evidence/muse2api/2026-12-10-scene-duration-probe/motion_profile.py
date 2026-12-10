"""Per-clip motion profile: mean abs diff of consecutive 96x54 grey frames, in 0.5 s bins,
normalised by the clip's median bin. Local FFmpeg only."""

import json
import subprocess
import sys

W, H = 96, 54


def frames(path):
    p = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            path,
            "-vf",
            f"scale={W}:{H},format=gray",
            "-f",
            "rawvideo",
            "-",
        ],
        capture_output=True,
        timeout=120,
        check=True,
    )
    b = p.stdout
    n = len(b) // (W * H)
    return [b[i * W * H : (i + 1) * W * H] for i in range(n)]


def fps(path):
    out = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=avg_frame_rate",
            "-of",
            "json",
            path,
        ],
        capture_output=True,
        timeout=30,
        check=True,
    ).stdout
    num, den = json.loads(out)["streams"][0]["avg_frame_rate"].split("/")
    return float(num) / float(den)


res = {}
for path in sys.argv[1:]:
    fr = frames(path)
    r = fps(path)
    diffs = [
        sum(abs(a - b) for a, b in zip(fr[i], fr[i - 1])) / (W * H)
        for i in range(1, len(fr))
    ]
    step = round(r / 2)
    bins = [
        sum(diffs[i : i + step]) / len(diffs[i : i + step])
        for i in range(0, len(diffs), step)
        if diffs[i : i + step]
    ]
    med = sorted(bins)[len(bins) // 2] or 1e-9
    res[path.split("/")[-1]] = {
        "fps": r,
        "seconds": round(len(fr) / r, 2),
        "rel": [round(x / med, 2) for x in bins],
    }
print(json.dumps(res, indent=1))
