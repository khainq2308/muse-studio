# Consistency audit (P0) of existing generations - 2026-10-29

- **Date:** 2026-10-29. No new paid generation was run; the gateway (`http://127.0.0.1:18610`) was
  not running. Everything below comes from the local dev database (`musestudio_dev.db`, read-only),
  media already on disk, and the personal gateway checkout `khainq2308/muse2api` at `57c6cf2`.
- **Why:** follow-up to `docs/research/2026-10-29-video-consistency-research.md`, P0
  ("measure before changing").

## 1. What the gateway advertises

The connection probe of 2026-10-28T17:07Z (`provider_connections.capabilities_snapshot`) reports
`video_first_frame: supported` and `video_references: supported`, with 2 gateway accounts.

## 2. What the last 10 successful videos actually used

From `generation_tasks.history_log`:

| When (UTC) | Shots | Conditioning | Reference images | Duration |
|---|---|---|---|---|
| 2026-10-27 03:36 | 7 | none (text-to-video) | none | 10 s |
| 2026-10-27 06:22 | 1 | operator first frame | not logged | — |
| 2026-10-27 14:06 | `sht_f50bda08` | operator first frame `ast_7be3a3a001` | not sent (payload had no reference field) | 6 s |
| 2026-10-27 14:14 | `sht_f50bda08` | same first frame | sent: 3 | 6 s |

Seven of ten were plain text-to-video at 10 s, so in those runs each shot re-imagined the
characters and the room.

## 3. Natural A/B on `sht_f50bda08` (with and without reference images)

`2026-10-29-ref-ab-contact.jpg`: top row is without references, bottom row is with 3 references.
Frames are at 1.5 fps.

- **The first frame is used.** Frame 0 of both takes matches the first-frame image: same blocking,
  sofa, fireplace on the right, stairs on the left. SSIM against the image is 0.456 without
  references and 0.468 with them. It is low because muse.ai re-frames the image to 1248x704; it
  is not a different picture.
- **Both takes then drift in the same ways:**
  - **Camera.** The prompt says `static`, yet the clip pushes in and re-frames. By the end it is a
    two-shot of Kenji and Mori, and Conan has left the frame.
  - **Screen direction.** Kenji starts facing the guests (screen-right), turns to the camera, then
    points screen-left toward the stairs. The three timed actions in 6 s (bow, Mori wipes rain,
    gesture) force this turn.
  - **Weather.** Rain streaks are drawn over the characters inside the room. The prompt contains
    `INTERIOR_WEATHER_RULE`, but see §4.
- **With references the result is no better, and worse on wardrobe.** Kenji gains a black bow tie,
  which appears in neither the reference sheet nor the first frame, and the finger marks become red
  rings. On this single sample the references did not improve identity.
- **The reference sheet is not neutral.** Kenji's sheet (`ast_bf4419bf1d`) has a purple/green
  coloured light gradient on a grey background rather than flat, even light, so it carries its own
  lighting into the references.
- **The prompt is long and repeats the image.** It is about 2,700 characters: style, 4 full
  character descriptions, room anchors, 3 timed actions and audio. It re-describes everything that
  is already in the first frame, which Google's image-to-video guidance says to avoid.

## 4. What the gateway does with a MuseStudio request

`src/muse2api/drivers/browser/driver.py`, `_media_prompt` (L599-607) and `generate_video`
(L825-855):

- **muse.ai is a chat agent driven through a browser.** The gateway prepends
  `Generate a video (aspect ratio …, N seconds long): …` and, when images are attached, an
  instruction naming the first image as the opening frame and the others as appearance references.
  muse.ai's own agent then chooses the model and interprets the text. The underlying video and
  image models are not exposed: no model name appears in the gateway source or README. A seed or
  camera parameter therefore cannot be passed.
- **`negative_prompt` is dropped.** The gateway's request schemas (`api/schemas.py`) have no
  negative field, so every negative MuseStudio sends is discarded without error. This includes the
  style negatives and `INTERIOR_NEGATIVE` ("rain indoors").

## Conclusions for the plan

1. First-frame conditioning works, so composition can be controlled through the keyframe.
2. Most drift happens **inside** a clip, after frame 0. Its causes are too many actions per shot,
   an uncontrolled camera, and a long prompt that an LLM agent re-interprets.
3. **Negatives never reach muse.ai.** Any "must not" has to be written as a short positive
   statement in the prompt itself, for example "the rain stays outside the windows".
4. References are unproven and possibly harmful as currently produced (non-neutral sheet,
   conflicting details). Keep them behind a flag until a controlled A/B shows they help.
5. A seed, a model choice or camera presets are not available through this gateway. The only
   levers are the keyframe, shorter and simpler text, one action per shot, and shorter clips.

## Not proven here

- One shot and one sample per arm. This is not a statistically meaningful A/B.
- Which model muse.ai runs behind its agent.
- Whether a short, motion-only prompt reduces the in-clip drift. That is the next paid experiment:
  the same shot and first frame, three arms (current prompt / motion-only prompt / motion-only
  with one action and the camera stated as "locked-off, no zoom").
