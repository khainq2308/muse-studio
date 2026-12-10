---
name: museflow-script-writer
description: Write an original short-film script in MuseFlow v2, the format MuseStudio imports and muse.ai renders, from any topic, idea, logline or rough story. Use whenever the user asks to write, draft or create a script, screenplay, storyboard or "kịch bản" (kịch bản phim, kịch bản video, viết kịch bản về …, tạo kịch bản từ ý tưởng …), or to turn an idea into MuseFlow, even if they do not name the format.
---

# Writing a MuseFlow v2 script

The deliverable is one plain-text `.museflow` file that MuseStudio validates without errors, and that muse.ai can render shot by shot without drifting. Read these two files before writing:
- [references/format.md](references/format.md): the skeleton, the fields, the vocabularies, the rules the validator checks, and the lessons from real runs.
- [references/example.museflow](references/example.museflow): a complete 30-second script that validates with no warnings. Match its level of detail.

Reply to the user in their language. The script follows the format's language rule: prompt-facing fields in English; titles, dialogue and narration in the project language (Vietnamese unless the user says otherwise).

## 1. Settle the brief

Take what the user gave you (topic, idea, characters, tone) and fill in the gaps with these defaults:

| Item | Default |
|---|---|
| Length | 30 s: 2 scenes of 15 s, 6 shots of 5 s. Up to 60 s if the idea needs it; beyond that, ask. |
| Frame | `16:9, 24fps` |
| Style | 2D Japanese anime, cel-shading, unless the topic clearly calls for another look |
| Cast | 1–3 characters, at most 4 in any shot |
| Sets | 1–2 locations |
| Dialogue | Vietnamese, short, only where it moves the story |

Ask at most one question, and only when the answer would change the whole script, such as a 9:16 social clip versus a 16:9 film. Otherwise proceed and list your assumptions in the reply.

**Originality:** create original characters, names, places and designs. If the user names an existing film, series or franchise, write an original story in that genre with new characters, and say so. Do not reproduce its characters, look, plot or dialogue.

## 2. Design before writing (keep it out of the file)

1. **Story shape.** Even 30 seconds needs a shape:
   - **Setup:** who wants what, shown in the first shot.
   - **Turn:** one obstacle, surprise or discovery.
   - **Payoff:** the one visual moment the film builds to.

   Write the logline in one sentence. Each scene must change something: a want, a place, a relationship or a piece of knowledge. Give the reason behind the situation in one visible detail (why the cat is lost, why the ticket matters); do not leave it unexplained.
2. **Beats per scene.** Each scene has a set, a time and weather state, and 2–4 beats.
3. **Shot list.** For each shot, decide:
   - **One cut and ONE main action**, 4–8 s, never over 10 s.
     - One subject does one thing. Small reactions such as a blink, a glance or a breath may come with it.
     - "Pulls out a towel, wraps the cat, lifts it" is three shots, or one action with the rest moved to the neighbouring shots.
     - As a rule of thumb, a 5 s shot holds at most 2–3 short clauses across all its beats.
   - **Shot size, angle and camera move** from the vocabularies.
   - **Who is visible**, and on which screen side: `screen-left`, `center` or `screen-right` only.
   - **What the first frame and the last frame show.**
   - **Cut or `nối tiếp`.** Chain only a true continuation, and keep the previous shot's size when the camera is static.

   Two more rules for the list:
   - Open **every** scene with a `wide` or `medium_wide` shot of the set and everyone in it.
   - Give each reveal its own short `close_up` or `extreme_close_up`.
4. **Identity locks.**
   - Write the 7 DNA fields for every character, concrete and visual ("large round thin-rimmed glasses", not "glasses").
   - Make `Phụ kiện nhận diện` one unmistakable detail, not the whole outfit again.
   - Give every speaking character a `Giọng`.
   - **Animals and creatures** use the same fields, read for an animal. See the animal template in `references/format.md`.
5. **Set layout.** Give fixed positions by screen side or wall, so every shot of the set agrees.
6. **Props and their state.**
   - Make a `[PROP]` for every object that is handled, passed, put down or matters to the story, including carried items like a flashlight, a towel or a ticket. Write each prop as one line. Readable writing on a prop goes in double quotes.
   - **Introduce a prop before it is used.** A towel that comes out of a pocket is first seen, or at least mentioned, in an earlier shot.
   - Plan where each prop is in every shot: who holds it, or where it lies.

## 3. Write the file

Follow the skeleton in `references/format.md`, field by field. Check each shot against the lessons table there:
- **`Đạo cụ` lists every prop that is visible or mentioned in the shot.** A flashlight put down on the ground in 2.1 is still listed in 2.1, and in every later shot where it can be seen.
- **Every change of state that must hold afterwards gets a `Liên tục` line in the shot where it happens**, for example `LINH_AN: raincoat hood down; SILVER_FLASHLIGHT: lying on the stone beside the crates`. Hood down, coat wet, door broken, prop put down, prop handed over: later shots inherit the fact until `subject: -` ends it.
- `Khung đầu` is only the first instant, and it says what has not happened yet ("the door is still closed; Hana is not visible yet").
- No facial detail in `wide` shots.
- A hands-only insert says `hands only` in `Bố cục`.
- **`Hướng` uses only the allowed words.** For each visible character, give a side (`screen-left`, `center` or `screen-right`) and a facing (`looks`/`walks` `screen-left`/`screen-right`, `at camera`, `away`, or `at CODE`). Write it in each scene's first shot and on every change of side or facing. Never write `center-right`, `left side` and the like.
- Dialogue and reaction shots use a `static` camera.
- `Hành động` beats are timed, hold one main action, and run to the end of the shot.
- Lines fit the shot, at about 2.5 words per second.
- The scene header's time range equals the sum of its shots.

The Studio also asks, per shot, from which side the camera sees each character (front, profile, back: `CHARACTER_VIEW_UNSPECIFIED`). MuseFlow has no field for it, so it is set in the Studio after import. Say so in the reply instead of trying to write it into the script.

## 4. Validate and fix

When the repository and its orchestrator environment are available, save the file and run:

```bash
apps/orchestrator/.venv/bin/python .agents/skills/museflow-script-writer/scripts/validate_museflow.py <file>.museflow
```

It runs MuseStudio's own parser (`analyze_v2`, the same check as the Studio's validate endpoint) and the prompt compiler's lints on every shot. Then:
1. **Fix every error**, and re-run until the exit code is 0.
2. **Fix every warning.** Keep one only if you can say why it is intended, and tell the user.
   Treat `BUSY_SHOT` hints as warnings too: split the shot or move steps to the shots around it, unless the clauses are tiny reactions.
3. **If the validator cannot run** (for example in a chat-only environment), check the file by hand against the "Rules the validator checks" section and the lessons table in `references/format.md`. Say in the reply that it was not machine-validated.
4. **Review the story logic** before delivering, as a continuity supervisor who sees only what is written. Check each shot for:
   - weather that reaches a covered place;
   - doors, windows or stairs the set lacks, or puts on another side;
   - anyone in `Khung đầu` who only arrives later, or anyone who appears without a way in;
   - props that appear without setup, vanish, double, change hands unseen, or are found where no earlier frame put them (in a `nối tiếp` shot, the previous `Khung cuối`);
   - posture and held items across cuts;
   - clocks and times;
   - a payoff already visible in `Khung đầu`;
   - lines that do not fit.

   Fix what you find. MuseStudio runs the same review with its chat model ("Rà logic kịch bản" on the Script stage, `POST /api/v1/projects/{project_id}/logic-review`). When its issues are pasted back, fix exactly those.

## 5. Deliver

- **The file.** Save it where the user asked; otherwise use `<slug>.museflow` in the current working directory. Write plain text only: no Markdown, no code fences inside the file. In a chat-only environment, give the whole file in one fenced code block instead.
- **The reply**, in the user's language:
  - the file path;
  - the logline;
  - a short shot table (shot, duration, size, what happens);
  - the assumptions you made;
  - the validator summary line, or "not machine-validated".
- **Next step in MuseStudio:** paste or import the file in the Studio's script page, then validate and apply it, and run "Rà logic kịch bản" before generating. The production half (frames, videos, takes, export) is the [muse-film-production](../muse-film-production/SKILL.md) skill.

## Gemini app on the web (skills)

The Gemini app replaced Gems with skills (November 2026). A Gemini-app skill cannot read this repository or run the validator, so [gemini-app/museflow-script-writer/](gemini-app/museflow-script-writer/) is a self-contained version to upload:
- `SKILL.md`: this workflow condensed, plus a self-check list that replaces the validator. It answers in Vietnamese, with the script in one code block.
- `references/format.md` and `references/example.txt`: copies of `references/format.md` (with a Gemini-app introduction) and `references/example.museflow`. The example is renamed `.txt`, because the Gemini app does not accept `.museflow`.

**Attach it with "Use now".** In a test on 2026-12-11, two plain requests ("viết giúp mình kịch bản…") came back as prose screenplays: once the skill was not used at all, once it was shown as loaded but not followed. With "Use now" (the skill's menu on Customize → Skills), a `museflow-script-writer` chip goes into the message box, and the same request returned a valid MuseFlow v2 script: 0 format errors in the validator. Its MuseStudio logic review found 6 issues. After the copied issues were sent back, Gemini fixed each one with a note per issue, and a second review found 1.

To update it, use **Replace skill** in the same menu and choose the `gemini-app/museflow-script-writer` folder; the dialog takes files or a folder, not a zip. Gemini applies the new version after about a minute and leaves the skill uninstalled, so press **Install** again and check that it is listed under Installed. For the first install, open Customize → Skills → Create → Upload and choose the same folder. The folder name must match the skill name, and the folder must contain no hidden files such as `.DS_Store`. When `references/` changes, copy it into `gemini-app/` again before uploading.
