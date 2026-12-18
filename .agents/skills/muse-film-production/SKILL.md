---
name: muse-film-production
description: Produce a finished multi-shot film with MuseStudio and muse.ai, end to end: import and review the script, prepare characters and references, draw first frames, generate the shots, check and pick takes, assemble and export, and record evidence. Use whenever the user asks to make, render, generate, produce or finish a film, video or clip from a MuseFlow script or MuseStudio project ("làm phim", "sinh video", "chạy luồng thật", "xuất phim"), to regenerate shots, or to test a prompt or pipeline change on real generations.
---

# Producing a film with MuseStudio

The usual split:
- **Gemini writes the script.** The user runs the Gemini-app version of [museflow-script-writer](../museflow-script-writer/SKILL.md), uploaded from its `gemini-app/` folder, and attaches it with "Use now" (plain requests may get a prose screenplay instead). The user then pastes the MuseFlow v2 script it returns.
- **MuseStudio and muse.ai make the video.** That is this skill.

Script fixes go back to Gemini, not into hand edits that Gemini will overwrite next time. Reply to the user in their language.

Generations cost real muse.ai quota. Spend the smallest number that answers the question, fix what can be fixed without generating first, and say how many generations each step will use. Some users pre-approve high-value tests; otherwise confirm before a batch.

## The gates (do not skip them)

On 2026-12-18 a 6-shot film was made with every check skipped. The logic review was not run, and videos were launched with `require_first_frame_qc: false` although the check had flagged 5 of 6 frames. Each shot looked fine on its own; the film did not:
- a character vanished from shots that framed his counter;
- another appeared in a chair earlier shots showed empty;
- there was a jump cut, and poses jumped across cuts;
- the sound was quiet and uneven.

The pipeline now enforces these gates. Keep them on, and say why in the evidence if you ever turn one off:

1. **Logic review before first frames.** `first-frame-images` refuses (422 `logic_review_*`) until the review is current and has no blocker. Fix the script and review again. `skip_logic_review: true` is for a deliberate test only.
2. **First-frame check before video.** Every new frame is checked, and a frame that does not pass is redrawn with the check's findings, up to 2 times. `batch/launch` holds unchecked frames by default (`require_first_frame_qc: true`). For a frame still in review after its redraws, read its issues and fix the script or the frame by hand. Do not animate it as it is.
3. **Judge the film, not the shots.** After assembling, watch the whole export:
   - who is visible where across each cut;
   - same-size cuts and skipped actions;
   - pose jumps;
   - the sound: `ffmpeg -af ebur128` (the export is normalised to about -16 LUFS) and `silencedetect=n=-45dB:d=1`.

   Report shot faults and film faults separately.

## 0. Bring up the real stack

- Start the stack with `bash scripts/studio.sh up`. It runs Redis, the muse2api gateway, the API on :8008, the ARQ worker and Studio Web on :5173, and it applies the migrations. Check it with `bash scripts/studio.sh status`.
- The [run-muse-studio](../run-muse-studio/SKILL.md) stack is different: it is a throwaway copy for UI checks without credits.
- The gateway must be ready: `curl -s http://127.0.0.1:18610/readyz` must show `accounts.available` ≥ 1 and `driver.capabilities.video_first_frame: true`.
- The worker does not reload code. After any backend change, restart the API and the worker before generating.
- Find the muse2api connection id with `GET /api/v1/connections`. `batch/launch` requires `model_id` (`muse-video`); images use `muse-image`, checks use `muse-chat`.

- **Every muse.ai account needs the custom skill `.agents/skills/muse-film-production/muse-app/film-set-continuity/`.**
  - Without it, muse.ai copies the request word for word, and the image model mirrors rooms when the camera faces south or west.
  - Install it once per account with one chat: ask muse to write `SKILL.md` and `skill.yaml` to `~/workspace/custom-skills/film-set-continuity/`, add a pointer line to `~/MEMORY.md`, and list both files with their sizes. To make sure the chat reaches the account you are installing on, disable the other accounts first (`PATCH /admin/accounts/{id}` with `{"enabled": false}`), then enable them again.
  - Evidence: `docs/evidence/muse2api/2026-12-17-set-reverse-view.md`.
- **Do not install `muse-app/film-shot-fidelity/`.**
  - It passes the shot request word for word and adds a fidelity contract for muse.ai's video worker.
  - On 2026-12-18 it gave no gain over MuseStudio's own prompts: 8/8 clean takes without it, 2/8 acting faults with it.
  - It is kept as a record. Evidence: `docs/evidence/muse2api/2026-12-18-shot-fidelity-skill.md`.

## 1. Project and script

- **Test runs go in a fresh copy.** Use `POST /api/v1/projects/{id}/duplicate` with `{"include_content": true, "name": "..."}`. Without the body it copies settings only. Judge only the new frames, and never put old frames beside new ones.
- **New film:** create it with `POST /api/v1/projects`. Check the script with `POST .../scripts/validate {"raw_content": ...}`, then import it with `POST .../scripts/import {"raw_content": ..., "auto_apply_proposal": true}`.
- **Review the logic before generating (gate 1):** `POST .../logic-review {"connection_id": ...}`, then poll `GET .../logic-review` until `done`. It costs one chat turn per 12 shots. It also checks `presence` (everyone at a fixed place listed in every shot that frames it) and `editing` (jump cuts, skipped actions, pose jumps).
- **Send the issues back to Gemini.** On the Script stage, "Sao chép để gửi Gemini" copies the issues as a message, with the script's shot codes (`SHOT 2.1`) and each suggested fix. Validator errors are sent back the same way.
  - The user pastes the message into the Gemini chat that wrote the script, and Gemini returns the whole corrected script.
  - Import it again (`replace_existing: true`) and review again, until `current: true` and nothing important is left.
  - Without Gemini in the loop, fix the script or the Story Bible directly.
  - Some issues are intentional, such as a clock jump at the payoff. Say so rather than "fixing" them.
- **Read the lints of every shot** (`GET .../shots`, `lint_report`) and fix what they point to:

| Lint | Fix |
|---|---|
| `SET_ELEMENT_UNDEFINED`, `SET_SIDE_CONFLICT` | Add the door, window or stairs to the set's `Bố cục` with its side, and use the same side in the shot. |
| `FRAME_CHAIN_SIZE_CHANGE` | A chained shot opens on the previous last frame, so it cannot reach another size. Make it a cut (`Nối khung: cắt`) or keep the size. |
| `FRAME_CHAIN_NEW_PROP` | Plant the prop in the previous shot (for example "lies out of sight under the bench"), or make the shot a cut. |
| `POST_CAMERA_MOVE` (info) | The push-in is made at export with a still camera; nothing to do. |
| `CLIP_TOO_LONG` | Split the shot. One generation is at most 10 s through the gateway. |

## 2. Characters and references

- Every character in a shot needs an approved reference image. Generate one with `POST .../story-bible/{code}/reference-images {"connection_id": ...}`, then look at it before using it.
- Regenerate any reference that is not 2048 px wide; older projects hold 498 px previews.
- A reference must contain no text or labels, because the video copies writing.
- Hair, glasses and outfit drift come from the first frame. Check them there, not in the video prompt.

## 3. First frames

- Draw them with `POST .../first-frame-images {"connection_id": ..., "shot_ids": [...], "only_missing": true}`. Frame-chained shots need none.
- With `AUTO_FIRST_FRAME_QC` on, the worker checks each new frame with the vision chat model (`shots[].first_frame_qc`).
- Look at every frame yourself as well:
  - the cast and their sides;
  - nobody who only comes in later;
  - closed doors where someone will enter;
  - no payoff drawn early (a hidden time stays hidden);
  - hands-only shots without faces.
- Redraw a frame that is wrong before any video is spent on it.

## 4. Videos

- Generate with `POST .../batch/launch {"connection_id": ..., "model_id": "muse-video", "only_changed": true, "require_first_frame_qc": true}`.
  - Chained shots wait for their upstream take and are queued automatically.
  - A held shot shows up in `blocked_shot_ids` with a `first_frame_qc_not_passed` warning.
- Follow progress with `GET /api/v1/queue/tasks`. Answer muse.ai questions (`AWAITING_INPUT`) from the Queue Monitor or `POST /api/v1/queue/tasks/{id}/reply`. Never let a task stay in `AWAITING_INPUT` silently.

## 5. Check and pick takes

For every take:
1. **Seam:** `seam_verdict` must be `match`. A `drift` take did not start from its first frame.
2. **Clip check:** `POST /api/v1/queue/shots/{shot}/takes/{take}/clip-check {"connection_id": ...}`, then read `clip_check` on `GET .../takes`. Treat it as advisory: on a project whose characters never match their references, every take comes back "review".
3. **Watch it:** extract 2 frames per second (`ffmpeg -i take.mp4 -vf fps=2,scale=400:-2,tile=10x1 strip.jpg`) and check:
   - the action beats;
   - camera and size;
   - who enters and from where;
   - props: count, holder, no float, no vanish;
   - weather;
   - writing;
   - identity at the end of the clip.

   For an unbiased verdict, give the strips and the script to a fresh reviewer agent that does not know what changed.
4. **Pick a take:** `POST .../takes/{take}/select`. Regenerate only what is broken, one change at a time, and fix the script or frame before the prompt.

## 6. Assemble and export

- Assemble with `POST .../timeline/assemble {"name": "..."}`, then export with `POST .../timeline/exports {"sequence_id": ...}`. Poll `GET .../timeline/exports/{id}` until it succeeds.
- Verify the file with `ffprobe` (codec, size, duration, audio) before you call it done. Push-ins made at export appear only in the exported file, not in the Studio preview.

## 7. Record evidence

For a test run or a change, write `docs/evidence/muse2api/<date>-<topic>.md` in the language of the existing evidence docs, with:
- the code commit, the gateway version and the project id;
- the generations spent;
- what was checked (seams, blind review) and the result table;
- contact sheets.

Keep claims to what the frames show, and keep failures in the record. Model work spent on a probe outside MuseStudio goes into the same folder, with the script that ran it.

## What real runs established (do not re-test without a new reason)

- **One generation is at most 10 s through the gateway.** A 30 s request comes back as joined 5 s clips that restart from the first frame. Two shots asked for in one 10 s generation cut at 2–3 s, not where asked.
- **Words do not control:**
  - how far or how fast the camera pushes (hence the export-time move);
  - rain falling under a roof;
  - invented writing on signs;
  - analog clock times.

  Spelled-out writing such as "21:47" spreads to other objects unless it is confined to its prop.
- **What the first frame shows is what the video keeps.** Leave someone who enters later out of it and they enter correctly. Draw a reveal into it and the reveal is lost.
- **Frame chaining:** a chained shot holds the previous shot's framing and cannot introduce a prop that was not in that frame.
- **Identical requests:** muse.ai may return the previous file for an identical request; duplicates are refused as `duplicate_result`.

The evidence behind these, with dates, is in `docs/evidence/muse2api/` and the roadmap in `docs/research/2026-12-10-muse-open-source-upgrade.md`.
