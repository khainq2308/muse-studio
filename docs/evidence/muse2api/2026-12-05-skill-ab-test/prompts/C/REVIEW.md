# Arm C (muse-video-prompt skill) review record

Script: `docs/evidence/muse2api/2026-12-05-ve-tau-real-flow/ve-tau-2147.museflow`, treated as the director's confirmed interview answers. The interview was skipped because the brief says not to ask questions; every remaining open item is a director-side design choice and is listed below.
Skill: `/Users/khainq/NAL/Vibe Coding/muse-video-prompt/` (SKILL.md and all 18 references read).
No generation API, gateway, Muse4AI or network service was called. Only `count_hanzi.py` and `validate_storyboard.py` were run.

## Production plan

| Shot | Global time | Local time | Link | First-frame input | Characters |
|---|---|---|---|---|---|
| 1.1 | 0:00–0:05 | 0–5 s | start | drawn from Khung đầu | AKIRA |
| 1.2 | 0:05–0:10 | 0–5 s | continuous | real decoded last frame of 1.1 (pending) | AKIRA |
| 1.3 | 0:10–0:15 | 0–5 s | cut | drawn | AKIRA (hands only) |
| 2.1 | 0:15–0:20 | 0–5 s | cut | drawn | AKIRA, HANA |
| 2.2 | 0:20–0:25 | 0–5 s | continuous | real decoded last frame of 2.1 (pending) | AKIRA, HANA |
| 2.3 | 0:25–0:30 | 0–5 s | cut | drawn | AKIRA, HANA |

The project's Muse limit is 10 s per request. All shots are 5 s, so no shot needed splitting. `validate_storyboard.py` was run on the plan JSON (scratch copy at `../../work-C/plan.json`). It declared continuity keys for camera, positions, costumes, umbrella, ticket and lantern, and returned: `OK: 6 segments; structural timing and declared continuity match. Visual/model behavior not validated.`

Every prompt uses the skill's segment structure: 【本段最高优先级】【本段概览】【输出形式】, then reference roles, characters/props, set/space, camera/composition, action timeline, light/colour, environment, sound, and continuity/exclusions. Key constraints (shot size, camera lock, cast count, left/right placement) are stated three times: at the top, in the relevant timeline beat, and in the closing block. Each segment includes a short film-level overview but is told to show only its own events. The Chinese file is the one to submit. The `en/` files are full counterparts, not summaries. The Vietnamese dialogue is kept byte-identical to the script (checked with a script; each line appears twice, once in the timeline and once in sound, for sync).

## Hanzi count (count_hanzi.py) and UTF-16 length of submitted files

| File | Han characters | UTF-16 units | ≤ 4000 | Note |
|---|---|---|---|---|
| 1.1.txt | 1577 | 2055 | yes | |
| 1.2.txt | 1547 | 2036 | yes | before seam anchor |
| 1.3.txt | 1486 | 1924 | yes | |
| 2.1.txt | 1634 | 2334 | yes | over 1600: two characters + dialogue (skill allows >1600 for several complex subjects) |
| 2.2.txt | 1625 | 2387 | yes | before seam anchor; same reason |
| 2.3.txt | 1598 | 2122 | yes | |

The seam anchor will add roughly 100–200 Han characters and 150–300 UTF-16 units to 1.2 and 2.2. Both stay well under 4000. Re-run count_hanzi.py after filling them.

## Round 1: user intent, facts, director design

Checked against the script field by field (characters, shot size, angle, camera move, composition, direction, first/last frame, action, emotion, dialogue, sound, link), design-coverage.md and muse-constraints.md.

Problems found and fixed:
1. **1.2 micro-expression in a wide frame.** The draft had Akira's eyebrows knitting. Because 1.2 inherits 1.1's wide framing (see conflict A), his face is about 1/3 frame height and a frown is not readable. Changed to body language: a pause, head tilt, and posture going from casual to attentive.
2. **1.2 invented bench armrests.** The set only says "long wooden bench", and 1.2's first frame is a real generated frame I cannot see. Removed the armrests: the umbrella now leans against the bench's left end.
3. **2.3 framing.** The draft said full figures for a medium-wide shot, which was inconsistent with the knee-up framing in 2.1. Changed to knee-up, with the eave, clock and rain above.
4. **2.3 "train does not approach" vs "headlight grows".** These contradict each other. Rewritten: the train is still far away, its body hidden in rain, and does not reach the platform within 5 s.
5. **Hana's reference image in Hana-less shots (1.1–1.3).** The test sends her sheet with every request. Each of those prompts says she does not appear and that the image must not be drawn into the frame. This targets the script's negatives "characters appearing", "extra people".
6. **Prop flow.** Umbrella: 1.1 closing → 1.2 strapped and leaned on the bench → scene 2 follows the first frame. Ticket: 1.2 under the bench → 1.3 in hands → 2.1 both hands → 2.2 raised by the left hand → 2.3 follows the first frame. Lantern: Hana's right hand in 2.1/2.2, so her near-camera left hand is free for the whistle. The script lists no props in 2.3, so 2.3 says "keep whatever the first frame shows; nothing added, nothing disappears, nothing changes hands". It does not force props into a drawn image it cannot see.

Checked with no change needed: dialogue owner, timing and tone (2.1 Hana at 3 s, gentle; 2.2 Akira at 0.5 s, calm); voices as specified; emotions mapped to visible acting at each shot size; the style block, palette, 16:9/24 fps and sound on are all present; the full NEGATIVE list is translated with whole-segment scope; the VIDEO SUFFIX is translated and bound to each shot's actual camera move.

## Round 2: simulated shoot (time, space, motion)

Problems found and fixed:
1. **1.3 light direction was mirrored.** In 1.1/1.2 the lamp post is screen-right, which is on Akira's left as he faces camera. 1.3 looks down along his own gaze, so the lamp is behind him on the left: frame upper-left, from behind the camera. Changed "upper right" to "upper left" in three places.
2. **1.3 camera position.** "Front-above" would have put his face in frame. Changed to "above his head, slightly forward, looking down along the direction he looks at his hands". This keeps the face out and the scarf naturally at the bottom edge.
3. **2.1 walking time.** The draft had Hana cover about 3 m in roughly 1 s while "tired". Re-timed: steps out 1–2 s, walks 3–4 small steps 2–4 s while raising the lantern and speaking at about 3 s, stops at 4–5 s.
4. **2.1 door opened twice.** At 0–1 s the door opened, then at 1–2 s she pushed it open again. Now: at 0–1 s it is pushed open a crack from inside (Akira turns to the sound), and at 1–2 s she pushes it fully open.
5. **1.1 step count.** Six or seven steps in 3 s was brisk for "unhurried". Reduced to four or five.
6. **2.3 whistle cord seen from behind.** Once both are turned away, the cord is not visible. Now only Akira's scarf end stirs.

Checked with no change needed: every shot is locked off except 1.3's slow push-in, with no conflicting camera words; 1.1's end state (umbrella mid-close) feeds 1.2's 0–1 s finish; 2.1's end state (Hana two steps away, lantern at chest height, ticket in Akira's hands) feeds 2.2; the 2.3 sound cues are in causal order (light and piano at 2 s, rail hum rising from 2 s, horn at 3 s); local times start at 0 and match the global slots; scene 1 clock at 21:40, scene 2 at 21:44 (2.1/2.2, not visible), clock at 21:47 in 2.3.

For 1.2 and 2.2, the seam-dependency text is at the very top: the first frame must be the uploaded real last frame itself, with no redraw, angle change, face/costume change or set rebuild. The first 0–2 s carry on the previous shot's direction and speed. `<<SEAM_ANCHOR>>` sits after the top-priority block and before the overview and timeline, as continuity-workflow.md requires. Both anchors are **pending**. No frames exist, the three-frame tables are empty, and no seam has been verified.

## Round 3: model readability and delivery

- Abstract words were turned into visible actions with subject, direction, speed and result. No dangling pronouns at the shot level ("she" or "he" always follows a named subject in the same beat).
- Text policy scoped: the only readable text in the film is the handwritten "21:47" on the ticket, in 1.3. The station clock is drawn with hands, not digits. In 2.2 the ticket writing "does not need to be readable". The red stamp has no letters. This reconciles the style's "no text" and the negative "garbled text" with the script's diegetic ticket and clock.
- Chinese and English were compared section by section: shot sizes, left/right, timings, dialogue (original Vietnamese in both), sound cues and exclusions all match. The English file for 1.2/2.2 also carries the `<<SEAM_ANCHOR>>` line.
- The prompts make no claims of platform capability. Reference roles are described by function (first-frame image, character reference 1 and 2), not by invented syntax. Wording such as "must be that image itself" states a goal; it is not a guarantee.
- Lengths: four files sit in 1400–1600. 2.1 and 2.2 run 25–34 characters over 1600. The skill allows this for several complex subjects, and the excess is the two-character identity lock plus the dialogue sync, not repetition. One redundant eyeline sentence in 2.1 was removed to trim.

## Script conflicts I did not silently resolve (director decisions)

A. **1.2 and 2.2: "medium" + "static" + continuous from a wider real last frame.** These cannot all hold in the same 5 s. The test fixes the first frame as 1.1's wide last frame (2.1's medium-wide for 2.2), and a static camera cannot change shot size. I applied the skill's rule for locked-off continuous shots: same camera position, direction, field of view and framing across segments. I also applied the script's own suffix: "the camera performs only the described movement". So 1.2/2.2 keep the previous shot's framing and do not push in. Medium size is not reached. The script's 1.2 composition ("Akira centre beside the bench, lamp post right background") is still largely true in the inherited frame. Alternatives for the director: make the shot a cut with a drawn medium first frame, or authorize a slow push-in.

B. **Ticket office position.** The set puts the ticket office on the LEFT. 2.1 puts its door at screen-right. 2.3 puts the clock above the ticket window at frame-left, with Akira left and Hana right in all three scene-2 shots. No single camera geometry satisfies all of this without a world-position swap between 2.2 and 2.3. The prompts describe scene 2 at screen level, following the script's per-shot directions and the drawn first frames (2.1: "left and right follow the first-frame image"). They do not assert a world-space reverse angle. The inconsistency stays in the script.

C. **"One red accent on the ticket stamp" vs Hana's red whistle cord.** The cord is kept as an identity item and called "only a thin red line". The stamp is named as the main red accent.

D. **Music.** The script gives music (a low piano note) only in 2.3. The other shots say "no music". This is an inference from the script's structure, and it protects the 2.3 sting.

E. **Design choices not in the script:** an analog station clock with hands; the headlight at the right-rear far end of the track (diagonal to the clock); Hana's lantern in the right hand and Akira raising the ticket with his left; moderate steady rain; approximate distances and frame proportions (stated as "about", not as controllable values). Each may need adjusting to the drawn first frames, which I have not seen.

## Not delivered / out of scope

- The skill by default also delivers first-frame and end-frame image prompts per segment. The test supplies its own first frames and listed only video prompts, so these were not written.
- Three-frame analysis, anchor text and seam verification for 1.2 and 2.2: see `1.2.anchor-template.md` and `2.2.anchor-template.md`. To be filled from the real decoded frames.
- No claim is made that any prompt has been validated on Muse.
