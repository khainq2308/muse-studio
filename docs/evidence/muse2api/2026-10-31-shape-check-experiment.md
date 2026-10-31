# Shape rules judged with reference images: experiment (2026-10-31)

Operator decision (2026-10-31): colours and left/right stay with the blind description of the frame
(QC reliability pilot); a separate experiment tests whether **shape** rules are better judged by
comparing the frame with the character's reference sheets; the new method is adopted only after it is
scored on labels made by a person (spec 13.4). Nothing here is wired into the product.
Data and scripts: `2026-10-31-shape-check-experiment/`.

## Why

The identity group (step 1D) judges a shape rule by describing the frame blind, then comparing two
texts ("round childlike face with large ears…" vs "round child face in side profile, visible ear").
Text loses what makes a face Conan's; a text comparison can mostly catch only a plain contradiction.
A side-by-side look at the frame and the face sheet may judge identity better, but the QC pilot also
saw a reference sheet lead one description ("left" wrist with the sheet, "right" without), which is
why the reference is kept away from colour and side rules.

## Design

- **Frames:** the 13 current first frames of Conan v3 that cast Conan (`frames.json`). They predate
  the approved design, which affects colours, not the shapes judged here.
- **Rules:** `CONAN_FACE` (face outline, ears, nose, eye shape), `CONAN_HAIR_STYLE` (silhouette:
  fringe locks, locks over the ears, the cowlick, the back), `CONAN_SCALE` (about 4 heads tall; only
  with the full body). Approved values as of 2026-10-31 (face signature without the expression).
- **Method A (current):** the product's identity group limited to these rules: two blind
  descriptions of the frame alone, then one text-only comparison (omissions are no mismatch).
- **Method B (candidate):** the frame, the approved face sheet and the turnaround in one request; the
  model compares shapes only (colours excluded, angle, pose and expression are not differences),
  feature by feature, `same`/`different`/`not_visible`/`uncertain`, with what it sees. Two
  independent calls. A rule fails when one of its visible features is `different`.
- **Policy, both methods:** as in the product, the critical `CONAN_SCALE` needs both calls to agree
  (else `uncertain`); the other rules take the first call. Both calls are recorded to measure
  agreement.
- **Labels:** made by a person in `label.html` (open it locally; it shows the frame, the face sheet,
  the turnaround and each rule's definition, never a model result), exported as
  `labels_human.json`. Per frame and rule: `pass`, `fail`, `not_visible`, `uncertain`.
- **Score:** `python compare.py DIR`: false positives (model fail on a true pass) and false negatives
  (model pass on a true fail) apart, per rule, with 95% Wilson intervals; `uncertain` counted apart;
  agreement of the two calls.

## Adoption bar (decided before the results)

Method B replaces A for a shape rule only if, on the labelled set:

1. it has no more false negatives than A on that rule, and
2. its false positives are not higher than A's by more than one frame, and
3. its two calls agree at least as often as A's.

Any change of prompt or threshold after the labels are seen is recorded with its effect on this set
(13.4.6). With 13 frames this is a diagnostic: a rule with fewer than 5 true fails is reported as
"too few samples", and a pass here does not prove the method elsewhere; the extended pilot (four
characters, regenerated frames, a second labeller) remains the gate.

## Known limits

- The frames may hold few true shape failures: if the labels find fewer than 5 per rule, false
  negatives cannot be measured and frames with known off-model faces must be added before any
  adoption.
- One character, one model (`muse-chat`), one reference set (the approved face sheet and turnaround).

## Results

Predictions: `predictions_a.json`, `predictions_b.json`, every request and reply in `calls.json`
(67 chat calls). The run stopped twice and was resumed from the files: a gateway 504 (the runner now
retries a retryable failure, as the product does) and one method-B answer with broken JSON (now asked
once more for JSON only, as the product's check does).

Model statuses before any label (not a score; which is right is for the labels to say):

| Rule | A: statuses | A: calls agree | B: statuses | B: calls agree |
|---|---|---|---|---|
| CONAN_FACE | 13 pass | 13/13 | 11 pass, 2 uncertain | 8/13 |
| CONAN_HAIR_STYLE | 12 pass, 1 fail (`sht_cd9dcc00`) | 13/13 | 12 pass, 1 uncertain | 11/13 |
| CONAN_SCALE | 10 not visible, 2 pass, 1 uncertain | 12/13 | 9 not visible, 1 pass, 3 uncertain | 11/13 |

Both methods pass almost every frame, so the set may hold few true shape failures (see Known limits):
the labels decide whether either method misses one.

Scores: pending the human labels (`labels_human.json` from `label.html`, then `compare.py`).
