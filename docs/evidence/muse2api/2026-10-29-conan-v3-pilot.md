# Conan v3 pilot: style image, first frames, full vs motion-only video prompt (2026-10-29)

- **Date:** 2026-10-29, local time UTC+7.
- **Gateway:** personal muse2api checkout `57c6cf2` (one local change in `config.py`), browser driver,
  2 accounts / 1 available, `/readyz` capabilities `video_first_frame: true`, `video_references: true`.
- **MuseStudio:** project `proj_96993063f7` "Conan TV: Biệt thự Ánh Trăng (v3)": MuseFlow v2 script
  of 55 shots (0 validation issues). The style entry carries one uploaded style image, a TV-anime
  still made by the operator in another tool.
- Requests went through the MuseStudio API, ARQ worker and queue (`reference_image_jobs`,
  `generation_tasks`). Cost: 15 reference images, 5 first frames and 4 video requests. Three video
  requests produced a clip; one ended in a provider question and was cancelled.

## 1. Style image and reference sheets

- 12 Story Bible references were rendered with the style image attached first. They took
  90–191 s each, with no provider questions.
- All characters come out in the target TV-anime look: thin uniform lines, flat cel shading with
  one shadow tone, and canonical designs.
- Three references were re-rendered after review:
  - The hallway had a double door, which contradicted the library's single door.
  - The library had extra busts instead of the horse statuette. A first re-render also drew a
    half-door partition in the foreground. The final layout text puts the door "behind the camera".
  - Yuka's cardigan read as a jacket.

## 2. First frames (`2026-10-29-pilot-first-frame-3_1.jpg`)

- **Shot 3.1** has six characters. References sent: style + Daiki + Kenji + Yuka (the cap is 4).
  - All six are recognisable and on the scripted screen sides: guests screen-left, household
    screen-right.
  - The three guests had no reference image and were drawn from the style image and text alone.
- **Shots 2.2, 8.2, 14.1 and 18.2** match the framing and screen-side text.
  - 18.2 places the kneeling silhouette mid-hallway rather than beside the door, and adds windows
    that the hallway reference does not have.
- **muse.ai ignores the requested aspect ratio for stills.** Four frames came back 1920x1280 (3:2)
  and 14.1 came back 1600x1600 (1:1), although the request says 16:9.

## 3. Videos: full prompt vs motion-only prompt (same first frames)

| Shot | Arm | Result |
|---|---|---|
| 2.2 (walk to the door, `static`) | full prompt (`tsk_9264cbcf34`) | 1152x768, 5 s. Identities stable; the camera pushes in, then **cuts** to a reverse angle behind the three (`2026-10-29-pilot-full-2_2.jpg`) |
| 2.2 | motion-only prompt (`tsk_075154b7c1`, `prompt_mode: motion`) | 1152x768, 5 s. Identities stable; a **hard cut right after frame 0** to a new porch angle, then a near-static camera (`2026-10-29-pilot-motion-2_2.jpg`) |
| 8.2 (pulse check, `static`) | full prompt (`tsk_ec9fa7a845`) | 1152x768, 5 s. Identities stable; the camera pushes in to a medium close-up (`2026-10-29-pilot-full-8_2.jpg`) |
| 8.2 | motion-only prompt (`tsk_2169481963`) | **no clip**: muse.ai answered with a question (below); the task was cancelled |

The muse.ai question on 8.2, quoted:

> "I can't make this exact 5-second, locked-off 16:9 clip from that first frame right now, so no
> new file was produced for it. I'm also not counting the earlier 5-second clip as a replacement,
> since that one was 3:2 and the camera moved."

## Findings

1. **Character and style drift is solved at this sample size.** In every clip the faces, hair,
   outfits and drawing style stay on model. The causes are the style image, the TV-anime style
   text and the reference sheets drawn from them.
2. **Camera control is the remaining problem, and it is a provider limit.** Neither prompt kept a
   `static` camera. With the explicit "locked-off, no zoom" wording, the agent declined.
3. **The video follows the first frame's aspect ratio (3:2), not the requested 16:9.** The
   agent's question names the mismatch. Clips will be letterboxed or cropped in a 16:9 timeline.
4. **The gateway reuses muse.ai conversation context.** The agent compared the motion-only
   request with "the earlier clip" of the same shot.
5. **The motion-only prompt did not reduce in-clip cuts on 2.2 (n=1).** It is half the length
   (~1,350 vs ~2,700 characters) and carries the avoid terms, which the gateway would otherwise
   drop.

## Not proven

- One clip per arm, so this is not a statistically meaningful A/B.
- Whether a 16:9-cropped first frame and a softer camera wording ("the camera stays still")
  avoid both the refusal and the in-clip cuts.
- Whether a fresh muse.ai conversation per task changes the result.

## 4. Retry after the fixes (same day, 21:40–22:10)

The changes behind this retry:
- First frames are cropped to the project ratio. A 1920x1280 frame becomes 1920x1080 PNG, with
  35% of the extra height cut from the top.
- The motion prompt is at version 2:
  - a static shot now says "the camera stays still and keeps the framing of the first frame";
  - the end state is dropped;
  - a new opening sentence asks for an independent request.

| Shot | Result |
|---|---|
| 8.2 (`tsk_2e113a3d9a`) | **1248x704 (16:9)**, 5 s. The camera holds still for about 2.5 s while Conan checks the pulse, then cuts to a closer reaction shot of Conan. Identities, room and lighting are unchanged across the cut, and there was no refusal (`2026-10-29-pilot-motion2-8_2.jpg`). Generation waited behind 2.2's question, which held the account |
| 2.2 (`tsk_b10a48e4df`) | muse.ai asked a question first: it "couldn't make this video" and was "not counting the earlier trio clip". The question was answered in Studio ("make the storyboard timing for this beat instead"). The delivered file `ast_3c7faceac2` is **byte-identical** (same sha256) to the earlier motion clip `ast_7658b6a192`, which came from the old 3:2 frame. It is not a new generation, and the take must not be used |

Further findings:
6. **Cropping fixes the aspect ratio of the video.** A 16:9 first frame gave a 16:9 clip.
7. **The softer camera wording removed the refusal on 8.2.** The camera was still for the first
   half of the clip, but one internal cut remains.
8. **muse.ai can hand back an earlier file as the result of a new task.** MuseStudio accepted it
   as a new take. A duplicate-result guard (refuse a result whose sha256 matches an existing take
   of the same shot) is needed. Byte-identical clips were also seen on 2026-10-26.
9. **muse.ai remembers earlier work across new threads.** The gateway opens a fresh thread for
   every media task (`_prepare` → `_new_thread`), so this memory is on muse.ai's side.
