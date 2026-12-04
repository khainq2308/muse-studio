# Identity check of step 1D, live run on Conan v3 (2026-10-31)

First live run of the `identity` group of the frame check (docs/CHARACTER_DNA_SPEC.md 9.2–9.6) and of
the intra-clip pilot, through the muse2api gateway with `muse-chat`. Chat only, no image generated.
Data and scripts: `2026-10-31-identity-check-pilot/`.

- **Rules:** Conan's 11 proposed rules (`POST …/dna/rules/propose`), treated as approved **inside the
  script's database session only**; the session is rolled back, so the rules stay `proposed` in the
  dev database for the operator to approve.
- **Images:** three first frames (`sht_58cad7c1` close-up, `sht_ca5db93a` watch raised, `sht_0ec485e6`
  crouching beside Kogoro) and take `tke_aa05a85773` of `sht_e92a5d07` (5 s, one beat `0–5s`, so three
  samples: 0 s, 2.5 s, 5 s; `coverage: full`).
- **Frames predate the approved design** (black hair, navy blazer, grey shorts), so hair, blazer and
  shorts are expected to fail. The same frames were in the QC reliability pilot.
- `run.py` made 18 chat calls (`calls.json`: every prompt and reply): per image two descriptions and
  one text comparison. `replay.py` re-judges the same 12 stage-A descriptions with the fixed code and
  asks only the 6 text comparisons again (`replay/`).

## What the run found in the code (fixed before commit)

| Fault seen in `results.json` | Cause | Fix |
|---|---|---|
| `CONAN_FACE` `not_visible` with a timing note on a close-up face; `uncertain` on another | the description "…, mouth not_visible" / "…, mouth uncertain" was read as the whole value unseen or uncertain | only a value that as a whole says not_visible or uncertain counts |
| `CONAN_WATCH` `fail` for "left_wrist" (two frames, one clip sample) | the underscore hid the word "wrist" from the body-part match | underscores and hyphens read as spaces |
| `CONAN_FACE` `fail` because the description did not mention the ears or nose | the text comparison counted an omission as a mismatch | the identity comparison says an omitted feature is no mismatch (9.2: a fail needs a contradiction); the sheet check's comparison is unchanged |
| `CONAN_EPISODE_UPPER` `fail` for "white collared shirt" (bow tie out of view at 5 s) | a missing accepted colour counted as a fail | missing group → `uncertain`; `fail` only on a rejected word or a colour outside the accepted ones |
| `UNEXPECTED_PERSON_PRESENT` "unknown" at 0 s and 5 s while cast member Daiki was "unclear" | an unnamed person was taken for a stranger | an unnamed person counts against a cast member not clearly seen first |

## Results after the fixes (replay of the same descriptions)

Conan's statuses (`call a / call b` for critical rules):

| Image | Hair colour | Blazer | Shorts | Watch | Glasses | Face, hairstyle |
|---|---|---|---|---|---|---|
| `sht_58cad7c1` | fail "dark brown" | fail "royal blue" | fail "light blue-grey" | pass/pass "left wrist" | pass/pass | pass |
| `sht_ca5db93a` | fail | fail | not visible | **fail/fail "right_wrist"** | pass/pass | pass |
| `sht_0ec485e6` | fail | fail | pass "light grey" | pass/pass | pass/pass | pass |
| take, 0 s | fail | fail | fail | pass/pass | pass/pass | pass; scale pass/pass |
| take, 2.5 s | fail | fail | not visible | not visible | pass/pass | pass |
| take, 5 s | fail | fail | not visible | not visible | pass/pass | pass; shirt `uncertain` (bow tie not described) |

No drift in the take; no unexpected person. Every frame goes to review (hair and blazer fail, as
expected for frames drawn before the design change).

**Checked by eye (by Claude, not by the operator; not ground truth in the sense of 13.4):** the watch
is on Conan's left wrist in `sht_58cad7c1` (he faces screen-left, his left side to the camera) and in
`sht_0ec485e6`, and on his right wrist in `sht_ca5db93a` (the true critical failure the QC pilot
labelled); the blazers are royal blue; the shorts in `sht_0ec485e6` are a borderline grey.

## Not proven here

- Accuracy: four images and three samples, no human labels. The extended pilot of 13.4 (four
  characters, regenerated frames, human labels) is still to run; every result stays `unconfirmed`.
- The fixes were made after seeing these replies; the replay shows their effect on the same
  descriptions only (13.4.6), not on new data.
- The intra-clip sampling on a clip with several beats (this take has one beat).
