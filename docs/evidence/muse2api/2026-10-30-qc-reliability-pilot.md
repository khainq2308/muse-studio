# QC reliability pilot on Conan v3 first frames (2026-10-30)

Step "QC reliability pilot" of docs/CHARACTER_DNA_SPEC.md (section 11, D32): measure how well the
`muse-chat` vision model judges per-rule identity checks before the reference system (1C) and the
identity checks (1D) are built. Data and scripts: `2026-10-30-qc-reliability-pilot/`.

- **Frames:** the 30 current first frames of project `proj_96993063f7` that show Conan, Ran, Yuka or
  Kenji (all of them; sizes from extreme close-up to wide). Most were generated before Conan's
  project design changed to black hair (14.5 of the spec), so his hair rule is expected to fail.
- **Rules:** 18 hand-written rules in the shape of spec 9.1 (`rules.json`), 186 rule answers.
- **Model:** `muse-chat` through the muse2api gateway (`run.py`): frame + the first reference image
  of up to three pilot characters + the rules with their expected values; five statuses per rule;
  a `fail` without a description of what was seen counts as `uncertain`.
- **Ground truth:** labelled by the operator (`labels_human.json`, `labeller: operator (human)`).
  Two AI pre-labels (`labels_ai_a.json`, `labels_ai_b.json`) were used only to find the 53 answers
  where the model and the two pre-labels disagreed; those were shown first, with the three opinions,
  and the 133 agreed answers were pre-filled for the operator to confirm or change. One labeller,
  no second person.
- **Relabel:** after the operator decided that navy and grey are required (see the blazer finding
  below), the operator relabelled Conan's blazer and shorts on his 13 frames (`relabel.json`):
  `CONAN_OUTFIT_TOP` pass → fail in 13/13, `CONAN_SHORTS` pass → fail in 9 (4 stay not visible).
  `labels_human_v2.json` is the merged ground truth; every figure below uses it.

## Three methods compared

- **Single stage** (`run.py`, `predictions.json`): one prompt with the expected value of each rule.
- **Two stages** (`run2.py`, `predictions2.json`): the model first describes hair, clothes, eyes and
  the watch wrist with **no expected value** (stage A, frame plus the reference sheets); code then
  compares the description with approved vocabularies (stage B: `navy` required, `royal`/`light
  blue` rejected; `grey` required, `blue` rejected; left wrist only). Presence and proportion rules
  keep the single-stage answer.
- **Two stages, revised** (`run3.py`, `predictions3.json`): stage A sees **the frame only**, the
  characters named by age and sex (no value a colour or side rule checks); it runs **twice,
  independently**, on every frame. A critical two-stage rule passes only when both calls pass, a
  disagreement is `uncertain`; other two-stage rules use the first call. Stage B is unchanged.

Scored with `compare.py DIR labels_human_v2.json [predictions file]`:

| Measure (95% Wilson interval) | Single stage | Two stages | Two stages, revised |
|---|---|---|---|
| False positives (model fail on a true pass) | 1/119 = 1% (0–5%) | 0/119 = 0% (0–3%) | **0/119 = 0% (0–3%)** |
| False negatives (model pass on a true fail) | 26/40 = 65% (50–78%) | 3/40 = 8% (3–20%) | 4/40 = 10% (4–23%) |
| — **critical** (`CONAN_WATCH_LEFT`) | 1/5 | 1/5 (`sht_ca5db93a`) | **0/5** (0–43%) |
| — major (`CONAN_HAIR_COLOR`, `CONAN_OUTFIT_TOP`) | 16/26 | 1/26 | 1/26 |
| — minor (`CONAN_SHORTS`) | 9/9 | 1/9 | 3/9 |
| True pass answered `uncertain` (sent to a person) | 3 | 7 | 19 (16%) |

- The revised method meets the bar set before 1B **on this set**: no critical false negative, no
  false positive. Five true critical failures only, so the interval is 0–43%; this is the pilot
  stage of spec 13.4, a diagnostic, not a gate.
- Its price is review work: 19 of 119 true passes become `uncertain` (`YUKA_EYES` 5, `YUKA_HAIR` 3,
  `KENJI_HAIR` 2, `RAN_EYES` 2, `RAN_HOODIE` 2, `CONAN_CHILD_SCALE` 2, others 1 each). The two calls
  disagree on 16 of 109 two-stage answers (15%).
- The remaining misses are boundary shades, not leading: `CONAN_SHORTS` described "grey" or "light
  grey" by both calls where the operator saw blue-grey (`sht_65e7d6da`, `sht_0ec485e6`; one
  disagreeing call in `sht_be501977`), and `CONAN_HAIR_COLOR` "black" by both calls in
  `sht_cd9dcc00`, labelled not black.
- One false fail outside the false-positive count: `sht_cd9dcc00` `CONAN_WATCH_LEFT`, both calls
  "no watch" where the operator saw no wrist (`not_visible`).

## Finding: the expected value leads the model

With the single stage, the model confirms the value the prompt states. A frame-only probe
(`blind.py`, `blind.json`, the 13 Conan frames, no reference image, no expected value) answered hair
"dark brown" 13/13 (human: fail 13/13), blazer "royal blue" 10, "blue" 2, "navy" 1; told "navy
blazer" and "black hair", the single-stage prompt answered `pass` in 13/13 and 3/13.

**Operator decision (2026-10-30): navy is required; royal blue is not navy, and the DNA is not
widened to fit the generated images.** Frames whose blazer really is royal blue fail the rule; the
same principle applies to the grey shorts. That decision is the relabel above.

## Finding: descriptions vary between calls; the reference effect is one answer

- The critical miss of `run2.py` (`sht_ca5db93a`, watch) was described "left" with the reference
  sheet and "right" in all three frame-only calls (`blind.py`, `run3.py` a and b). That is the only
  answer here that points to the reference sheet leading the description; one answer is not proof.
- An earlier version of this note also attributed `sht_cd9dcc00` hair "black" and shorts "grey" to
  the reference sheet. The frame-only calls of `run3.py` give the same answers, so those are
  variation between calls, not an effect of the reference (Conan's reference shows dark brown hair
  and blue-grey shorts, spec 14.1).
- Borderline shades (navy vs royal, grey vs blue-grey, eye colours in small faces) change from one
  call to the next; agreement of two calls turns those into `uncertain` instead of a pass.

## Consequences for step 1D

1. Colour and side rules use two stages: a description with no expected value, then a comparison
   in code against approved vocabularies. The single stage stays only for presence rules (glasses,
   a vest), which had no false negative here.
2. Stage A sees the frame only; the reference sheets go to identity and proportion checks, not to
   the colour/side description.
3. Critical rules pass only when two independent descriptions agree; a disagreement is `uncertain`
   and goes to a person. This roughly doubles the vision calls for frames with critical colour or
   side rules.
4. Approved DNA values carry explicit colour boundaries (what counts as navy, as grey), as stage B
   needs them to decide; the grey-vs-blue-grey misses show that a word boundary alone is weak for
   minor shade rules.
5. The `uncertain` rate (16% of true passes) is the cost to plan for in the review queue.

## Not proven here

- Accuracy beyond these 30 frames and four characters; 40 true failures, only 5 on a critical rule,
  so the intervals are wide. The extended pilot (13.4) has to show it on the four characters'
  regenerated frames.
- Agreement between two people (one human labeller).
- That the reference sheet leads descriptions in general (one answer).
