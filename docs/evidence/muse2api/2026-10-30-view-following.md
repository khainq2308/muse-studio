# muse.ai view-following experiment (2026-10-30) — provisional, AI pre-labels only

Experiment of docs/CHARACTER_DNA_SPEC.md 14.6 (operator decision 2026-10-30): does the muse.ai image
model draw the face view and the face side that the view sentence asks for? Data and scripts:
`2026-10-30-view-following/`.

**Status: provisional.** The two label sets are AI pre-labels (`labels_ai_a.json`, `labels_ai_b.json`);
no person has confirmed them yet (spec 13.4: a person confirms every label). The figures below may
change after that confirmation.

## Set-up

- **Model and configuration:** `muse-image` through the muse2api gateway (revision `57c6cf2`, plus
  the uncommitted fix of the "please attach" nudge described below, which was **not** running during
  the experiment), connection `conn_874fe6e7`, 2026-10-30 14:37–15:30 UTC.
- **Conditions held fixed:** Conan alone; shot `sht_d007b39a` of Conan v3 (close-up, eye level,
  living room) with a neutral opening ("stands still, calm, arms relaxed"), no screen direction, no
  previous shot; the first-frame prompt and references exactly as the pipeline builds them (style
  image, the living-room master frame, Conan's reference). Only the view sentence of step 1B changes
  (`services/shot_state.view_sentence`). Run on a copy of the dev database (`run.py`).
- **Cases (7 × 4 images):** front; front with the head turned to Conan's own left (expected: face
  toward screen-right, right cheek seen); the same to his own right; three-quarter with his left or
  right side toward the camera; profile, left or right.
- **Labels:** shuffled, case hidden (`gen_label.py`); per image the face angle, the way the face
  points on screen and the gaze. The side seen is derived in code (`score.py`): a face pointing
  screen-left shows the left cheek (D46).

## A delivery error found during the run

`front_turn_right_1` is byte-identical to `front_turn_left_4`. The gateway log shows why: the
"turned right" render failed at muse.ai ("the generation hit an unexpected error and no file was
produced"), the gateway's "please attach the final image" nudge followed, and muse.ai attached the
previous request's file from its workspace. That image is excluded (27 images scored). Two fixes
came out of it: the nudge no longer fires on progress notes (muse2api), and a reference or first
frame image whose bytes are already in the project now fails with `duplicate_result` instead of being
stored (`ReferenceImageService._store`).

## Provisional results (AI pre-labels; 95% Wilson intervals)

| Case | Face angle A / B | Correct side A / B | Mirrored A / B |
|---|---|---|---|
| front | 3/4 / 3/4 | 3/4 / 3/4 (camera) | — |
| front, head to own left | 4/4 / 4/4 | 1/4 / 1/4 | 3 / 3 |
| front, head to own right | 3/3 / 3/3 | 1/3 / 1/3 | 2 / 2 |
| three-quarter, left side | 4/4 / 2/4 | 1/4 / 1/4 | 3 / 1 |
| three-quarter, right side | 4/4 / 4/4 | 2/4 / 2/4 | 2 / 2 |
| profile, left | 0/4 / 1/4 | 1/4 / 1/4 | 3 / 3 |
| profile, right | 1/4 / 2/4 | 2/4 / 2/4 | 2 / 2 |
| **all** | 19/27 / 19/27 | **11/27 (25–59%) / 11/27** | **15 / 13 of 23 sided images** |

The two AI label sets agree on the way the face points in 25 of 27 images, on the angle in 23, on
the gaze in 20.

## Reading (provisional)

- **The side is not followed:** of 23 images that should show one side, about 13–15 are mirrored.
  The side drawn is close to chance, and for "turned to his own left" it is mostly screen-left, the
  viewer's left: the model reads the character's own left as the screen's left.
- **Turning is followed, the angle partly:** turned and three-quarter requests give a turned face;
  profile requests mostly come back as three-quarter.
- Under the operator decision, the rule of D46 stays; what changes is the prompt, the references or
  the check. The obvious candidate is to add the derived screen terms to the view sentence ("his face
  points toward the right side of the image; we see his right cheek"), which the compiler can compute
  from the face view without changing any rule, then repeat this experiment under the same conditions.

## Not proven here

- The labels: AI pre-labels until a person confirms them, the nine images where the two disagree
  first.
- Any other character, size, angle or model; four images per case only.
