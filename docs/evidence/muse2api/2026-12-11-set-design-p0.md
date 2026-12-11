# P0: floor plan → camera views → first frames (2026-12-11)

The experiment behind [the set-design proposal](../../research/2026-12-11-set-design-workflow.md), phase P0. Question: can muse.ai image generation turn a floor plan into eye-level views from chosen camera positions, and do first frames built on those views keep one room seen from several sides?

- **Date:** 2026-12-11.
- **Code:** orchestrator `d2570ec`. Arm A ran on that commit. Arm B ran on that commit plus the uncommitted P1 prompt change: role notes for every reference image, and the location's lighting kept beside the shot's own.
- **Gateway:** muse2api browser driver, one account (`/readyz`: `video_first_frame` and `video_references` true).
- **Model:** default image model (`muse-image`), project aspect 16:9.
- **Requests:** only existing endpoints:
  - `POST /story-bible/{code}/reference-images` (custom `prompt` + `reference_asset_ids`)
  - `PATCH /shots/{id}` (`reference_asset_ids` + `shot_state.reference_tags` = `layout`)
  - `POST /shots/{id}/first-frame-image`
- **Spend:** 22 image generations, no video:
  - 1 plan
  - 9 views (4 + 3 + 2 ablations)
  - 5 first frames in arm A
  - 7 first frames in arm B (5 + 2 reruns)
- **Projects:** two fresh copies (`include_content`) of Conan v4 (`proj_313fc028c7`):
  - arm A: `proj_e94ccb1237`
  - arm B: `proj_9790195671`

  Only new frames were judged. The set is `loc_library`, used by 30 shots of the episode.
- **Shots:** five library shots from different directions:
  - the establishing master, looking north;
  - Kogoro near the doorway, and Ran in the doorway (both reverse shots, looking south);
  - the leather armchair (looking west);
  - Kenji by the fireplace (looking north-east).

![P0 summary](2026-12-11-set-design-p0.jpg)

Row 1: plan, C1, C2, C3, C4 views. Row 2: arm A. Row 3: arm B (final).

## Results

| Step | Variant | Outcome |
|---|---|---|
| Plan | Prompt: 90° orthographic cutaway, north at top, wall-by-wall layout; existing location sheet attached | 1/1 usable. Every wall, the door, the window, the desk, the armchair and the fireplace are where the sheet and the layout put them. No text. |
| Views, round 1 | Plan **and** the existing sheet attached ("sheet = materials only"); camera position and facing given; no per-wall sentence | **1/4**. Only C1 (the sheet's own direction) was right. C2, C3 and C4 came back as the sheet's north-facing view; C2 was its mirror image. |
| Views, round 2 | Plan only; position and facing, plus "straight ahead is the SOUTH wall: …; screen-left the EAST wall: …; screen-right the WEST wall: …; behind the camera, not visible: …" | **3/3** (C2, C3, C4). Door, shelves, window, desk and fireplace are on the right sides. Same materials and rug as the plan; the fireplace mantel design differs between C2 and C4. |
| Ablation C2a | Per-wall sentence, **no plan** | Layout right, **different room**: purple walls, gilt-framed paintings, another fireplace. |
| Ablation C2b | Plan, **no per-wall sentence** | Same room materials, **wrong space**: stretched into a corridor, the desk in front of the camera although it is behind it. |
| Arm A first frames | Current best practice: scene master first, then the other shots use its frame (location sheet as fallback) | 5/5 the same room and visually consistent, but **all five look north**. The two doorway shots never show the door; the layout text even says "the door is behind the camera, so wide views never show it". |
| Arm B first frames, run 1 | View still as the operator `layout` image + P1 role notes; **old screen-relative layout text** | s1, s4 and s5 match their camera (C1, C3, C4). **s2 and s3 (reverse, C2) fail**: the text "door in the SOUTH wall behind the camera… bookshelves on the screen-LEFT wall" won over the image, and both came back facing north. |
| Arm B first frames, run 2 (s2, s3) | Layout rewritten wall by wall (no screen-left/right, no "behind the camera"), plus the camera's per-wall sentence appended to the composition | **2/2** match C2: the door straight ahead, the armchair and shelves screen-right, the fireplace screen-left. Small drifts: in Ran's frame, the desk props moved onto the side table; in Kogoro's, the fireplace is lit. |

## What this decides for P2–P4

1. **A view needs both the plan and the per-wall sentence.** The plan carries the room's identity; the sentence carries the direction. Never attach an earlier eye-level view of the room next to the plan when drawing a new direction: the model copies that view.
2. **The layout must be stored wall by wall, in compass terms** (N/E/S/W walls and corners), not screen-left/right. The per-wall sentence of a camera is then derived mechanically from its facing. Screen-relative layout text is only true for one camera and overrides the view image for the others.
3. **When a shot has a camera, its first frame must say the camera's per-wall sentence**, and the shot's own composition must not contradict it. Kogoro's composition still says "facing screen-right toward the desk", although the desk is behind camera C2. That needs a lint.
4. The role notes of P1 went out as designed: "Image 2 sets the layout of the place for this shot…", "Image 3 is the identity reference of …". P0 cannot isolate their effect from the views'.

## Limits

- One set, one style (2D TV anime), one account, one sample per variant. Round-2 views and the ablations differ in more than one word, so the attribution in point 1 rests on two single samples.
- The camera positions were chosen by hand and written in words, not placed on the image. The click-to-place UI and the derivation from plan coordinates are untested.
- No video was generated. Whether muse.ai keeps the set through the clip from these first frames is not measured.

## P2 real-path check (same day, after the P2 backend)

The new endpoints drove the whole chain on arm B (`proj_9790195671`, set `loc_library`).
- The first account's muse.ai cookies had expired (`muse.ai redirected to login`), so a second account was added to the gateway.
- The prompts were built by the code, not written by hand.
- Spend: 3 image generations (plan, one view, one first frame), plus the one failed plan job.

![P2 real path](2026-12-11-set-design-p2-real.jpg)

Plan → view of camera C1 (near the NORTH wall, facing SOUTH) → first frame of "Ran in the doorway".

1. **Walls and camera:** `PUT …/set/walls` with the wall-by-wall layout, then `POST …/set/cameras` (facing `south`). The derived camera sentence is the one P0 measured 3/3 with.
2. **Floor plan:** `POST …/set/floor-plan` sent the style image and the location sheet. The plan matches the layout. The armchair sits in the south-west, which is still on the west wall.
3. **View:** `POST …/set/cameras/{id}/view` sent only the style image and the plan. It shows the door with its bolt ahead, the fireplace at the left edge, the pictures and the side table on the left, and the shelves with the armchair on the right. It was cropped to 16:9 (2048×1152) and attached unapproved.
4. **Approve and assign:** the view was approved and the camera assigned to two shots with `set_camera_id`.
   - Kogoro's composition ("facing screen-right toward the desk") got `SET_CAMERA_BEHIND` for the desk.
   - Ran's first frame request had the slots style, character and `set_view`. The setting line was the camera sentence, and every image had a role note.
5. **First frame:** Ran's first frame matches the view. The door is behind her, the fireplace on the left and the armchair and shelves on the right. The desk props stayed off the side table (in P0 run 2 they had moved onto it).
   - Not a set issue: Ran stands screen-right facing left, although her composition says screen-left facing right.
