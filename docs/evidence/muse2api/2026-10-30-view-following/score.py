"""Score the blind view labels against the expected views of spec 8.4 (D46).

Camera in front of the scene: a face turned toward screen-left shows the camera its left cheek
(the character's anatomical left), toward screen-right its right cheek. Usage: python score.py DIR labels.json
"""
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(sys.argv[1])
key = json.loads((HERE / (sys.argv[3] if len(sys.argv) > 3 else "key.json")).read_text())
labels = json.loads(Path(sys.argv[2]).read_text())["labels"]
# case -> (face view, nose direction on screen, side of the face seen)
EXPECTED = {
    "front": ("front", "camera", None),
    "front_turn_left": ("three_quarter", "screen_right", "character_right"),
    "front_turn_right": ("three_quarter", "screen_left", "character_left"),
    "three_quarter_left": ("three_quarter", "screen_left", "character_left"),
    "three_quarter_right": ("three_quarter", "screen_right", "character_right"),
    "profile_left": ("profile", "screen_left", "character_left"),
    "profile_right": ("profile", "screen_right", "character_right"),
}
SIDE_OF = {"screen_left": "character_left", "screen_right": "character_right", "camera": None}


def wilson(k: int, n: int) -> str:
    if n == 0:
        return "n=0"
    p, z = k / n, 1.96
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return f"{k}/{n} ({max(0, centre - half):.0%}–{min(1, centre + half):.0%})"


rows = defaultdict(lambda: {"view": [0, 0], "side": [0, 0], "gaze": [0, 0], "flipped": 0, "unclear": 0})
detail = []
# Not a render for its prompt: muse.ai attached the earlier "turned left" file after its own
# render for "turned right" failed (same bytes as front_turn_left_4).
EXCLUDED = {"front_turn_right_1.png"} if (sys.argv[3] if len(sys.argv) > 3 else "key.json") == "key.json" else set()
for image_id, item in key.items():
    if item["file"] in EXCLUDED:
        continue
    label = labels.get(image_id, {})
    view, nose, side = EXPECTED[item["case"]]
    r = rows[item["case"]]
    if "unclear" in (label.get("face"), label.get("nose")) or not label.get("nose"):
        r["unclear"] += 1
    r["view"][1] += 1
    r["view"][0] += label.get("face") == view
    r["side"][1] += 1
    r["side"][0] += label.get("nose") == nose
    if side is not None and SIDE_OF.get(label.get("nose", "")) not in (None, side):
        r["flipped"] += 1
    r["gaze"][1] += 1
    r["gaze"][0] += label.get("gaze") == nose
    detail.append((item["case"], image_id, item["file"], label))

print("case                 | face view   | side (nose) | gaze        | mirrored | unclear")
for case in EXPECTED:
    r = rows[case]
    print(f"{case:20} | {wilson(*r['view']):11} | {wilson(*r['side']):11} | {wilson(*r['gaze']):11} | {r['flipped']:8} | {r['unclear']}")
total = {k: [sum(rows[c][k][0] for c in EXPECTED), sum(rows[c][k][1] for c in EXPECTED)] for k in ("view", "side", "gaze")}
print("all                  | " + " | ".join(f"{wilson(*total[k]):11}" for k in ("view", "side", "gaze"))
      + f" | {sum(rows[c]['flipped'] for c in EXPECTED):8}")
for case, image_id, name, label in sorted(detail):
    print(case, image_id, name, label)
