# Conan v4 fresh project: first frames with DNA v2 (2026-10-31)

Operator decision: test in a fresh project and judge only new frames. Conan v3 and every other old
project were deleted (DB backed up first); `proj_313fc028c7` is a copy of v3 without generated media.
Code at commit 4f72539 (outfit kept in the prompt, check reads DNA v2, one-tuft cowlick question).
Data and script: `2026-10-31-conan-v4-fresh-project/` (`run.py`, `results.json`, `contact_sheet.jpg`).

- **Prompts:** all 13 Conan blocks say "navy blazer"; Keep, face, black hair, glasses and the watch
  on the left wrist fit; the Avoid line was dropped by the budget in 11 of 13.
- **Images:** 13 of 13 succeeded. `sht_6213f09d4f` took 14 images' worth of time: muse.ai answered
  with a question instead of an image, the gateway gave up after 600 s, the job sent it once more
  (2 image requests for that shot).
- **Check:** stopped by the operator after 4 of 13 frames were checked; the pending check states of
  the other 9 were cleared.

## Identity group, Conan (4 checked frames)

| Shot | Hair colour | Blazer | Shorts | Cowlick side | Others |
|---|---|---|---|---|---|
| `sht_3733f00411` wide | fail "dark brown" | pass "dark navy" | pass grey | uncertain | face, eyes, scale, glasses, shirt, shoes pass |
| `sht_6213f09d4f` medium | fail "dark brown" | fail "dark blue" | pass grey | uncertain | watch uncertain |
| `sht_7c91c1ec9e` wide | fail "dark brown" | pass "navy blue" | pass light grey | uncertain "centre" | scale pass |
| `sht_0ace622f21` close | fail "dark brown" | fail "royal blue" | not visible | uncertain | face, glasses pass |

## By eye (Claude, not the operator; not ground truth), all 13 frames

- **Shorts:** grey wherever they show. **Glasses, bow tie, sneakers, watch:** present.
- **Hair:** near-black; a dark brown tint in the wider shots, so "dark brown" is plausible there.
- **Blazer:** navy-looking in the wide shots, medium/royal blue in the close-ups (4, 10, 11, 13)
  although the prompt now says navy. Not tested: whether the attached reference sheets pull it.
- **Cowlick:** an upright tuft on top in most frames; the side question now gets "uncertain" or
  "centre" instead of false fails, so the rule rarely decides.
