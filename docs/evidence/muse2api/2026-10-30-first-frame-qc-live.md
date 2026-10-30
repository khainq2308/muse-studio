# First-frame QC with muse-chat on the Conan v3 pilot shots (2026-10-30)

- **Date:** 2026-10-30, 01:00–02:30 local time (UTC+7).
- **Gateway:** personal muse2api checkout `57c6cf2`, browser driver, model `muse-chat`.
- **MuseStudio:** project `proj_96993063f7` (Conan v3) on the dev SQLite database at migration
  `0014_shot_first_frame_qc`. Requests went through `POST /api/v1/projects/{id}/first-frame-qc` and
  the ARQ job `frame_qc_batch_job`.
- **Cost:** one chat turn per frame, plus one retry turn for shot 8.2. No image or video generation.

## 1. Probe before building (chat through the adapter)

| Case | Time | Reply |
|---|---|---|
| Plain text "Reply with exactly the word PONG." | 29 s | `PONG` |
| Conan reference + shot 8.2 frame (Conan is in it) | 33 s | `present: true, matches_reference: true, screen_side: "right"`, no differences |
| Kenji reference + the same frame (Kenji is not in it) | 34 s | `present: false`; "the slumped older man is Daiki, not Kenji", plus outfit, glasses and pose differences |

muse-chat reads attached images, returns the requested JSON, and tells a present character from an
absent one.

## 2. Checks through the queue

| Shot | Verdict | Reported issues |
|---|---|---|
| 2.2 (trio walking to the door) | pass | none |
| 3.1 (six characters greeting) | pass | none. Only three reference images fit; the other cast members were checked against their locked text |
| 8.2 (Conan checks Daiki) | review | Conan (right) and Daiki (left) present and matching. The pose differs from the script: the hand is on Daiki's shoulder rather than two fingers at his neck, and he is not on tiptoe |
| 14.1 (eureka close-up) | review | the silver wristwatch is on Conan's right wrist; the DNA and reference place it on the left |
| 18.2 (sepia flashback in the hallway) | review | only one white eye visible; a wide high-angle framing instead of a tighter one on the figure and the door; the lines do not read as two ends held in the fingers |

- **What was checked by eye.** 8.2 and 18.2 were compared with the frames: the issues match
  what the frames show. The wristwatch on 14.1 is in a part of the frame that was not inspected by
  eye.
- **The first 8.2 attempt failed** with "The QC reply has no JSON object" (an answer in prose).
  The service now asks once more in the same conversation for the JSON only; the requeued check
  succeeded.

## Not proven here

- Five frames, one run each: false-pass and false-review rates are unknown.
- Checks of video frames (only first frames are checked).
- How long a full project batch takes. About 30 s per frame was observed, so roughly 30 minutes
  for 55 shots while the account is free.
