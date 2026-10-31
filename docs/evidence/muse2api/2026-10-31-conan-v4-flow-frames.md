# Conan v4: first frames drawn with Google Flow (2026-10-31)

Project `proj_313fc028c7` after its reference images were redrawn with Flow
(`2026-10-31-flow-references/`) and the operator approved Conan's new canonical, face sheet and
turnaround and changed the DNA blazer to "blue blazer". Model `flow-image` (Nano Banana 2.1 through
the muse2api Flow driver, commit b61c238); check: QC v3 on muse-chat. Only these new frames are judged.
Data and script: `2026-10-31-conan-v4-flow-frames/` (`run.py`, `results.json`, `contact_sheet.jpg`).

- **Prompts:** all 13 say "blue blazer", none say "navy"; 2–4 reference images each.
- **Images:** 11 of 13 succeeded. Two failed in the Flow driver, not in the image:
  `sht_7c91c1ec9e` "the render did not start after three clicks on Generate" and
  `sht_0ace622f21` "reference 3 was not added to the prompt box". Not retried.
- **Check:** all 11 checked; 1 pass, 10 review. No Conan rule failed except hair colour (6) and
  cowlick side (1).

## Identity group, Conan (11 frames)

| Rule | pass | fail | uncertain / not visible |
|---|---|---|---|
| Face, hair style, glasses, shirt | 11 each | 0 | 0 |
| Eye colour | 10 | 0 | 1 uncertain |
| Shorts | 6 | 0 | 5 not visible |
| Footwear | 1 | 0 | 2 uncertain, 8 not visible |
| Scale | 1 | 0 | 10 not visible |
| Blazer ("blue blazer") | 11 | 0 | 0 (seen: navy, dark blue, royal blue, medium blue) |
| Watch (left wrist) | 6 | 0 | 1 uncertain, 4 not visible |
| Hair colour ("black") | 5 | 6 | 0 — every fail is "dark brown" or "very dark brown, almost black" |
| Cowlick side (own left) | 4 | 1 (`sht_b0d5098bf2`, "right") | 6 |

## By eye (Claude, not the operator; not ground truth)

- Conan reads as the same character in all 11 frames: blue blazer, red bow tie, white shirt,
  grey shorts, round glasses, watch where the hand shows.
- **Hair:** very dark brown to near-black, the same in every frame. The 6 hair fails are a
  vocabulary question (does "black" accept near-black dark brown?), not drift between frames.
  That is an operator decision on the rule; not changed here.
- **Blazer:** varies from navy to royal blue with lighting; the DNA now accepts both.
- **Cowlick:** an upright tuft on top in every frame; its side is hard to tell in profile and
  back views, so "uncertain" is expected.
- Every image carries Flow's sparkle watermark (bottom right); it is kept.
