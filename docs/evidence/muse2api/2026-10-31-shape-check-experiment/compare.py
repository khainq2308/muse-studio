"""Score methods A and B against the human labels (spec 13.4: false positives and false negatives apart,
95% Wilson intervals, too few samples reported as such).

Usage: python compare.py DIR   (reads labels_human.json, predictions_a.json, predictions_b.json)
- false positive: the method says fail where the person says pass;
- false negative: the method says pass where the person says fail;
- `uncertain` from a method on a judged label is counted apart (it sends the frame to a person).
"""
import json
import math
import sys
from pathlib import Path

HERE = Path(sys.argv[1])
RULES = ("CONAN_FACE", "CONAN_HAIR_STYLE", "CONAN_SCALE")
MIN_SAMPLES = 5


def wilson(k: int, n: int) -> str:
    if n == 0:
        return "no samples"
    z = 1.96
    p = k / n
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    text = f"{k}/{n} = {p:.0%} ({max(0, centre - half):.0%}–{min(1, centre + half):.0%})"
    return text + (" — too few samples for a rate" if n < MIN_SAMPLES else "")


def main() -> None:
    labels = json.loads((HERE / "labels_human.json").read_text())["labels"]
    for method in ("a", "b"):
        predictions = json.loads((HERE / f"predictions_{method}.json").read_text())
        print(f"== method {method.upper()}")
        for rule in (*RULES, "all"):
            rules = RULES if rule == "all" else (rule,)
            fp = fn = uncertain = agree = judged = 0
            passes = fails = 0
            for frame, by_rule in labels.items():
                for r in rules:
                    truth = (by_rule.get(r) or {}).get("status")
                    pred = (predictions.get(frame) or {}).get(r)
                    if truth not in ("pass", "fail") or pred is None:
                        continue
                    judged += 1
                    calls = pred.get("calls") or []
                    agree += len(set(calls)) == 1
                    passes += truth == "pass"
                    fails += truth == "fail"
                    if pred["status"] == "uncertain":
                        uncertain += 1
                    elif truth == "pass" and pred["status"] == "fail":
                        fp += 1
                    elif truth == "fail" and pred["status"] == "pass":
                        fn += 1
            print(f"  {rule}: judged {judged}; false positives {wilson(fp, passes)}; false negatives {wilson(fn, fails)}; "
                  f"uncertain {uncertain}; both calls agree {agree}/{judged}")


main()
