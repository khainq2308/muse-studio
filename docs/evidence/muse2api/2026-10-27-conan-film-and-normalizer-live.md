# 30-shot film through the real gateway, and the MuseFlow v2 normalizer on muse-chat - 2026-10-26/27

- **Dates:** 2026-10-26 21:55 to 2026-10-27 01:20 (local time UTC+7).
- **MuseStudio:** branch `feat/museflow-v2-queue-workflow-fixes` (commit `e529fbf` plus the
  evidence commit), running on the development environment: API `uvicorn --reload` on
  127.0.0.1:8000 (SQLite), one ARQ worker, Redis, studio-web on Vite.
- **Gateway:** personal muse2api checkout, browser driver (headless Chrome), one muse.ai account,
  `account_max_concurrency=1`, `MUSE2API_VIDEO_TIMEOUT=1200`. Connection `max_concurrency` set to 1.
- The runs were started by the coding assistant at the repository owner's explicit request
  (quota spending accepted). The gateway key was only passed in commands, never printed.

## 1. The account produces keyframe fallbacks, not AI video

The muse.ai account is region-blocked (HTTP 403) for the real video model. In its own thread the
muse.ai agent told the operator that generation was blocked and that it built "a local fallback
from 2 keyframes, not real AI video". Frame analysis of the clips confirms it
(`2026-10-27-fallback-frame-strips.jpg`): shot 4 holds the same mid-stride pose of both characters
for 4 s while the camera pushes in, then cuts to a second still; shot 12 zooms on one still and
cross-dissolves to a second one. Every task still reports `succeeded` with a valid 1920x1080,
24 fps, 10 s H.264 file: **neither the gateway nor MuseStudio can detect the fallback today.**
Everything below proves the pipeline, not model quality.

## 2. 30-shot film, script to MP4

- **Project:** "Conan: Phòng kín biệt thự Ánh Trăng", 16:9, 24 fps; 30 scenes x 10 s converted by
  hand to MuseFlow v1 (one shot per scene) with an English Story Bible (7 characters, 4 sets,
  style lock, 16 negative terms). All 30 shots compiled with no lint issue; prompts 2.4–2.7 k chars.
- **Generation:** production workflow `production_v1` (preflight with quota confirmation, gate
  approved, `only_changed`), real `muse-video` through the gateway. Shot 1 was generated alone first
  to check duration and framing (10.0 s, 1920x1080, 24 fps, matches the script).
- **Defects found and fixed during the run (all in the branch, with tests):**
  1. `max_concurrency=2` was exceeded (4 tasks in the gateway at once): the slot count was read
     outside a transaction on SQLite. Fixed with a no-op write that locks the connection row.
  2. The gateway failed a task with `no_account_available` (nothing generated) and MuseStudio
     marked it permanently failed. Now re-dispatched within `max_attempts`.
  3. Tasks were dispatched in random order. Now by priority, then shot order, then age.
  4. The workflow's WaitForTask ignored a manual retry of the failed shot and would have failed the
     run. It now follows the newer task of the same shot.
  5. The queue drawer showed "5" recent successes when 6 had finished (display cap). Now shows the
     total and how many are not listed.
- **Incident:** a draft migration (0006, SQLite batch mode) cascade-deleted every task and take of
  the development database at 23:50; all rows were restored from a backup taken just before, the
  queue resumed, and the cause was fixed (ADR-019). The first workflow run (`run_9613e3e843`)
  failed because of it.
- **Result:** 30/30 shots with a selected take (one shot regenerated after the `no_account_available`
  failure). Second workflow run `run_62d2e84437`: VideoGenerate skipped all 30 shots (no new
  generation), timeline `seq_df2c7da857`, export `exp_14f5282c5a` in 223 s.
- **Export (ffprobe):** H.264 1920x1080, 24 fps, 7200 frames, AAC audio stream, duration
  **300.000 s**, 57.8 MB. One frame per scene: `2026-10-27-conan-film-contact.jpg` (the story reads in
  order; the scene-15 frame falls inside a fallback cross-dissolve).
- **Consistency observed:** main characters (Conan, Ran, Mori, Yuka) stay recognisable from the
  text locks alone; a secondary character (Kenji) and room layouts drift between shots. No
  reference images were used.

## 3. MuseFlow v2 normalizer on the real chat model

- **Input:** the operator's own scene-block script format, reduced to its lock sections and 6
  difficult scenes (`[STYLE LOCK]`, `[CHAR LOCK]` with 7 characters, `[SET LOCK]` with 4 sets,
  `[VIDEO SUFFIX]`, `[NEGATIVE]`, scenes 2, 8, 13, 21, 22, 26).
- **Run:** `POST /api/v1/projects/{id}/scripts/normalize` with connection `muse2api`, model
  `muse-chat`, after the video queue had drained (chat and video share the single account).
  Job `nrm_791d1efa01`: queued at 01:15:30, succeeded at 01:19:42 (**251 s**), progress 3/3,
  **4 chat requests** (header, 2 scene batches, 1 repair round).
- **Result:** **valid v2 on the first live run: 0 errors, 0 warnings** from the strict validator;
  18,206 characters; 6 scenes split into 12 shots whose durations add up to each 10 s scene.
  Output: `2026-10-27-normalizer-output.museflow.txt`.
- **Quality notes:** set layouts name walls ("door on the SOUTH wall", "window on the NORTH wall");
  5 plot props were extracted (pendulum clock, nylon line, sliding bolt, clockwork release,
  handkerchief); every character got a voice; shot-level outfits record wet clothes; each source
  negative was kept on its shot. The two errors of the old heuristic parser are gone: scene 2 no
  longer casts Daiki (he is only mentioned), and "Mori" resolves to `KOGORO_MORI`.
- **Deviation found:** the model turned a narration line into dialogue for Kenji and added a short
  line for Mori from an action beat. The normalizer rules were tightened afterwards (narration stays
  `NARRATOR` with its wording; no new lines for characters). Not re-run after that change.

## 4. Not proven here

- Real text-to-video quality (the account only produces fallbacks). A second account later
  returned real video for one 4 s test clip: `2026-10-27-new-account-real-video.md`.
- Whether `muse-video` speaks the `Audio:` section of a v2 prompt.
- The normalizer on a full 30-scene script, and after the tightened rules.
