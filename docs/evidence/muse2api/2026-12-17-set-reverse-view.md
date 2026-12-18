# Reverse views and a muse.ai custom skill for shot-reverse-shot: real run (2026-12-17)

**Question.** A reel on AI filmmaking recommends drawing the room from every main direction before any shot. It uses three references: a top-down miniature of the room with N/S/E/W marked, a still per camera direction (for example 南→北 and 北→南), and the cast. MuseStudio already draws a view for each camera the user places (#135), but a shot without a camera has no view. This run asks two things:
1. Do reverse shots stay truer to the set when the reverse view is drawn first?
2. Does a custom skill installed in muse.ai, which turns compass positions into screen sides, fix the mirroring that remains?

**Answer.**
1. **The view is followed closely, faults included.** With view S, all three south shots copied it, including the coat rack and map it had swapped around the door. Without a view, the reverse wide shot mirrored the side walls.
2. **The skill fixed the mirroring in this run.** With the skill installed, the redrawn view S was correct. All 6 redrawn south frames matched the layout: 3 without a view, 3 with the new view. Before the skill, the same shots had 1 of 3 and 3 of 3 faults. Each shot was drawn once per condition, and muse.ai could not be made to quote what it added to the image prompt (see Limits).

## Setup

- Code at `5e7ca07` with the two gateway fixes below. Gateway muse2api 0.5.0, browser driver, accounts `thuong883355` and `pthanh`.
- **Script:** a new one written for this run, not an old one: [`2026-12-17-set-reverse-view.museflow`](2026-12-17-set-reverse-view.museflow) ("Tiệm sửa đàn bên cảng").
  - One room, two characters, six 5 s dialogue shots.
  - Shots 1.1, 1.2 and 2.2 face NORTH: a round porthole window, a workbench, and three violins on a shelf.
  - Shots 1.3, 2.1 and 2.3 face SOUTH: the door with a green glass panel, a coat rack with a yellow raincoat on the EAST side of the door, and a framed sea map on the WEST side.
  - The piano stands on the EAST wall and the guitars on the WEST wall.
  - Facing south, the correct order from left to right is: piano | raincoat, door, map | guitars.
  - The script validator reported 0 errors and 0 warnings.
- **Base project `proj_7f1c32674a`:**
  - character and location references;
  - walls written by compass;
  - the floor plan;
  - camera N (south side, facing north) with an approved view, assigned to the north shots;
  - a camera view (which side of each character faces the camera) on every shot.
- **A, `proj_915407036d`:** only camera N. The south shots use the location reference and the layout text.
- **B, `proj_f5d76c0fb7`:** camera N plus camera S (north side, facing south), whose approved view is assigned to the south shots.
- Only the south shots differ between the arms. The north shots were drawn in A only.

![plan and view N](2026-12-17-set-reverse-view-plates.jpg)

The north shots in A match view N. The window, the violins and the workbench are in place, and the speakers keep their sides.

![north shots, A](2026-12-17-set-reverse-view-north.jpg)

## The muse.ai skill

Asked directly, muse.ai said it loads user skills from `~/workspace/custom-skills/<name>/`, which hold `SKILL.md` and `skill.yaml`. With `include_in_prompt: true`, the skill's description is in every conversation. It also said:
- the image model sees only the prompt and the images muse sends;
- muse copies the user's request word for word by default.

So the skill has to make muse add to the prompt.

- **The skill:** [`.agents/skills/muse-film-production/muse-app/film-set-continuity/`](../../../.agents/skills/muse-film-production/muse-app/film-set-continuity/SKILL.md). It does three things:
  - gives a compass-to-screen table for each facing;
  - asks muse to translate every compass word, including those inside a wall's description;
  - appends a "Screen layout for this camera" block, ending with "behind the camera, NOT visible".
- **Installation:** one chat on each account (the other account was disabled in the gateway for that chat). muse wrote both files and a pointer line in `~/MEMORY.md`. The sizes it listed matched the source: 4308 and 465 bytes.

## Results (the three south shots)

![south views before and after the skill](2026-12-17-set-reverse-view-south-views.jpg)

View S before the skill (left) has the coat rack and the map swapped around the door. View S after the skill (right) is correct.

![south frames](2026-12-17-set-reverse-view-south.jpg)

Rows, top to bottom:
1. A before the skill.
2. A with the skill.
3. B with the old view S.
4. B with the skill and the new view S.

Columns: 1.3, 2.1 and 2.3.

| Condition | 1.3 Lan Chi MCU | 2.1 reverse wide | 2.3 Lan Chi MCU | Faults |
|---|---|---|---|---|
| A, no view, before the skill | correct | **guitars on the left** (west wall mirrored) | correct | 1/3 |
| B, old view S (swapped), before the skill | **map left, raincoat right** | side walls correct, **door items swapped** | **door items swapped** | 3/3 |
| A, no view, with the skill | correct | correct: piano, raincoat, door, map, guitars | correct | **0/3** |
| B, new view S, with the skill | correct | correct | correct | **0/3** |

Not counted: the first B run. It was drawn without camera S, because the operator script sent the camera assignment to a wrong shot id: zsh does not split `$VAR` into words, and the 404 was discarded. MuseStudio was not at fault. The run was redrawn as row 3.

## Second script and controls (2026-12-18)

The second script is [`2026-12-17-set-reverse-view-2.museflow`](2026-12-17-set-reverse-view-2.museflow) ("Quán mì đêm"). It turns the camera along the EAST–WEST axis, the two rows of the table the first script did not use.

- **Facing WEST** (shots 1.1, 1.2 and 2.2), left to right: fish tank wall | fridge, counter, stove | jar shelves.
- **Facing EAST** (shots 1.3, 2.1 and 2.3), left to right: jar shelves | entrance door, window with the red lantern | fish tank.

Every shot faces one way or the other, so every frame counts.

Projects:
- base `proj_c833088cac`;
- A `proj_39e8268a22`, no cameras;
- B `proj_71572a57d7`, with camera W (east side, facing west) and camera E (west side, facing east), both with approved views.

**With the skill.** Both views were correct at the first draw:

![views W and E](2026-12-17-set-reverse-view-s2-views.jpg)

All 12 first frames match the layout. Rows: A facing west, A facing east, B facing west, B facing east.

![script 2 with the skill](2026-12-17-set-reverse-view-s2-skill.jpg)

**Without the skill (control).** The skill was moved out of `~/workspace/custom-skills/` on both accounts and its `MEMORY.md` line was removed. Then A's six frames were drawn again, with the same prompts:

![script 2 without the skill](2026-12-17-set-reverse-view-s2-noskill.jpg)

| Shot | Faces | Without the skill | With the skill |
|---|---|---|---|
| 1.1 wide | west | camera turned north: jars ahead, door and window on the right | correct |
| 1.2 MCU | west | **mirrored**: stove left, fridge right | correct |
| 2.2 MCU | west | **mirrored**, fish tank on the right | correct |
| 1.3 MCU | east | correct | correct |
| 2.1 wide | east | **the west counter, which is behind the camera, fills the left** | correct |
| 2.3 MCU | east | correct | correct |
| Faults | | **4/6** | **0/6** (A), 0/6 (B) |

**The server-side fix on its own** (`screen_directions` in `services/set_design.py`, still without the skill). View S of the first script was drawn twice. Before the fix, the same prompt had swapped the coat rack and the map. Both draws came out correct: piano | raincoat, door, map | guitars.

![view S with the server fix, no skill](2026-12-17-set-reverse-view-server-fix-views.jpg)

The skill was then installed again on both accounts. Each listing showed both files and the `MEMORY.md` line.

**All conditions together:**

| | Without the skill | With the skill |
|---|---|---|
| Frames facing a side or reverse wall | 8/12 faults (script 1: 4/6; script 2: 4/6) | **0/18** |
| Camera views | 1/1 wrong (old sentence) | 3/3 correct |
| Camera views, server fix only | 2/2 correct | — |

## Limits

- Each shot was drawn once per condition. Two scripts and four facings give 18/18 correct with the skill against 8/12 faults without it, but each condition is still a single draw.
- It is not confirmed that muse.ai applied the skill on each request:
  - The gateway returned muse's first interim message ("checking the record…") instead of its answer, so muse could not be made to quote the block it appended.
  - The evidence is in the frames. In A, the prompt was the same before and after the skill, and only the skill changed: the mirrored wall in 2.1 was gone.
- The skill lives in each muse.ai account. A new account needs it installed again.
- The server-side fix only reaches prompts that carry a camera sentence (camera views, and shots taken from a camera). A shot without a camera still sends the location's own layout, so on an account without the skill it keeps the faults in the control above.

## Generations

- **Second script and controls (2026-12-18): 27 images.** 4 references (one retried after a muse.ai internal error), the floor plan, 2 views, 12 frames with the skill, 6 frames without it, and 2 views with the server fix. Chat turns: 4 to disable and enable the skill.

- **Before the skill: 15 images.** 3 references, the floor plan, 2 views, and 9 first frames (A 6, B 3, the B set that was not counted).
- **After the skill: 10 images.** 3 B redraws (row 3, without the skill), view S, and 6 first frames.
- About 3 more were spent on muse.ai in attempts that failed before the gateway fixes.
- Chat turns: 1 question about skills, 2 installs and 3 checks.

## Gateway faults found and fixed during the run

Both are in `apps/muse2api/src/muse2api/drivers/browser/`.

1. muse.ai's image viewer ignored the synthetic Escape the driver sent, so the viewer stayed open over the composer. The tab's next request then failed with "send button not found and Enter did not submit".
   - The driver now presses a real Escape through CDP.
   - It retires the tab if the viewer is still open.
2. The viewer is now a gallery. Its thumbnail strip also holds the images attached to the request, at the same 2048 px as the result. The driver picked the largest natural width, so it could take the attached floor plan instead of the generated view, which then reported "muse.ai returned a file it had already delivered".
   - It now picks the image drawn largest on screen.
   - Checked live: views N and S came back as new images, and no viewer was left open.
