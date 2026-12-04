# Conan's first frames regenerated with DNA v2 (2026-10-31)

Operator request: verify the DNA v2 changes on frames generated with the current approved DNA, not on
frames drawn before the redesign. Data and script: `2026-10-31-conan-dna-v2-frames/`.

- **Run:** `run.py` staged a first-frame batch for the 13 Conan v3 shots that cast Conan
  (`muse-image` through muse2api, `only_missing=False`; 13 images, all succeeded), then ran the
  first-frame check (QC version 3: the v2 group and the identity group of step 1D) on each new frame.
- **Recorded:** `results.json` (per shot: the compiled prompt, the reference selection, old and new
  asset, the full check result); `contact_sheet.jpg` (old frame left, new frame right).
- **DNA at the time:** Conan ready (readiness empty), 12 approved rules including
  `CONAN_COWLICK_SIDE`; approved face sheet and turnaround.

## Identity group, Conan's rules (13 frames)

| Rule | pass | fail | uncertain | not visible | What the blind description saw on a fail |
|---|---|---|---|---|---|
| `CONAN_HAIR_COLOR` (black) | 3 | 10 | 0 | 0 | "dark brown" ×4, "very dark brown, near/almost black" ×6 |
| `CONAN_EPISODE_OUTERWEAR` (navy blazer) | 3 | 10 | 0 | 0 | "royal blue" ×7, "dark blue" ×3 |
| `CONAN_EPISODE_LOWER` (grey shorts) | 10 | 0 | 0 | 3 | — |
| `CONAN_WATCH` (left wrist, critical) | 4 | 1 | 6 | 2 | "right wrist, on the hanging arm" (both calls) |
| `CONAN_COWLICK_SIDE` (own left) | 1 | 5 | 7 | 0 | "right" named for some strand in each fail |

Every frame went to review. No provider error, no unexpected person.

## Checked by eye (by Claude, not the operator; not ground truth in the sense of 13.4)

- **Shorts: fixed.** Grey in every new frame where they show; light blue in the old ones.
- **Hair: darker, not yet black.** Clearly darker than the old mid-brown; near-black in the close-ups
  (`sht_c3937327`, `sht_ca5db93a`, `sht_58cad7c1`, `sht_37c4ae05`), still a visible dark brown in
  several wider shots (`sht_d62ce866`, `sht_3f4a6672`, `sht_0ec485e6`). The fails look mostly real.
- **Blazer: not fixed.** Medium/royal blue in the close-ups; navy only in a few frames.
- **Watch, `sht_e92a5d07`: false critical fail.** Conan faces screen-left (his left side to the
  camera); the hanging arm in front is his left arm and the watch is on it. Both descriptions said
  "right wrist".
- **Cowlick side: false fails.** `sht_ca5db93a` and `sht_3f4a6672` face the camera with the upright
  tuft on the image right, his own left (correct), yet fail: the description also named long strands
  on "the person's right side", and the rule's reject word matched them. `sht_c3937327` has the top of
  the head out of frame; a flared side lock was described as the cowlick. `sht_d62ce866` and
  `sht_0ec485e6` cannot be settled by eye at this size.

## Faults found (not fixed in this note)

1. **The prompt drops Conan's outfit and props.** In 12 of 13 prompts the character block stops after
   the face and hair: no "navy blazer", no "grey shorts", no glasses, no watch. The block budget
   (`prompt_budgets.default.character_words` = 60) is spent first by `Keep:` (~17 words) and `Avoid:`
   (~30 words, which repeats the whole cowlick sentence with "right"), so the outfit and prop parts
   are omitted. The model is told "Avoid: royal blue blazer" without being told the blazer is navy.
   This is a regression of the 1D ordering (Keep/Avoid placed right after the view).
2. **The v2 group of the check judges against version-1 text.** `qc_prompt` gives the chat model the
   entry's `immutable_traits` ("dark brown hair") and `current_outfit` ("light blue shorts") as the
   "locked look", so it flagged the correct grey shorts in `sht_cd9dcc00` and `sht_d62ce866`.
3. **`CONAN_COWLICK_SIDE` reads every strand's side.** A reject word anywhere in the strand
   description fails the rule, though the description lists several strands.
4. **Vocabulary decisions left open:** whether "dark blue" counts as navy, and whether "near black"
   counts as black. Both are operator decisions; changing them after seeing these frames must be
   recorded with its effect (13.4.6).

## Not proven here

- One generation per shot, one image model; colours vary between generations.
- No human labels for these frames; every check result stays `unconfirmed`.
- Fault 1 means this run does not yet test the DNA v2 outfit in the prompt: the outfit came only from
  the reference images.
