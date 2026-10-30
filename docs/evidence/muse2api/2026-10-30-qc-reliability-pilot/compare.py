"""Compare the model's answers with a person's labels (spec 13.4): false positives and negatives.

Usage: python compare.py DIR labels.json [predictions.json]
False positive = the model says fail, the person says pass. False negative = the model says pass,
the person says fail. Both are reported per category and severity with the sample size and a 95%
Wilson interval; the confusion matrix covers all five statuses.
"""
import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(sys.argv[1])
labels = json.loads(Path(sys.argv[2]).read_text())["labels"]
preds = json.loads((HERE / (sys.argv[3] if len(sys.argv) > 3 else "predictions.json")).read_text())
rules = {r["rule_id"]: r for rs in json.loads((HERE / "rules.json").read_text()).values() for r in rs}
STATUSES = ("pass", "fail", "uncertain", "not_visible", "not_applicable")


def wilson(k: int, n: int) -> str:
    if n == 0:
        return "n=0"
    p, z = k / n, 1.96
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return f"{k}/{n} = {p:.0%} (95% CI {max(0, centre - half):.0%}–{min(1, centre + half):.0%})"


confusion = Counter()
fp = defaultdict(lambda: [0, 0])   # group -> [model fail on a true pass, true passes]
fn = defaultdict(lambda: [0, 0])   # group -> [model pass on a true fail, true fails]
unlabelled = 0
for shot, pred in preds.items():
    for r in (pred.get("result") or {}).get("rules", []):
        truth = labels.get(shot, {}).get(r["rule_id"])
        if truth not in STATUSES:
            unlabelled += 1
            continue
        confusion[(truth, r["status"])] += 1
        rule = rules[r["rule_id"]]
        for group in ("all", f"category:{rule['category']}", f"severity:{rule['severity']}", f"rule:{r['rule_id']}"):
            if truth == "pass":
                fp[group][1] += 1
                fp[group][0] += r["status"] == "fail"
            if truth == "fail":
                fn[group][1] += 1
                fn[group][0] += r["status"] == "pass"

print(f"unlabelled rule answers: {unlabelled}\n")
print("confusion (rows = person, columns = model):")
print("person \\ model".ljust(16) + "".join(s[:13].ljust(14) for s in STATUSES))
for t in STATUSES:
    print(t.ljust(16) + "".join(str(confusion[(t, m)]).ljust(14) for m in STATUSES))
print("\nfalse positives (model fail on a true pass):")
for g in sorted(fp):
    print(f"  {g:24} {wilson(*fp[g])}")
print("\nfalse negatives (model pass on a true fail):")
for g in sorted(fn):
    print(f"  {g:24} {wilson(*fn[g])}")
unexpected = sum(1 for s in labels.values() if s.get("UNEXPECTED_PERSON"))
print(f"\nframes the person marked with an unexpected person: {unexpected}")
