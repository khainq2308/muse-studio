# Real-browser full flow through the UI against a real muse.ai gateway - 2026-10-26

> **Correction (2026-10-27).** The muse.ai account used for this run is region-blocked (HTTP 403)
> for the real video model. On 2026-10-26 the operator saw the muse.ai agent state, in its own
> thread, that "real video generation is still blocked (403), so this is a local fallback built
> from 2 keyframes, not real AI video"; frame analysis of later clips from the same account shows
> still images with a camera pan/zoom and a cut or cross-dissolve to a second still
> (`docs/evidence/muse2api/2026-10-27-conan-film-and-normalizer-live.md`). The clips recorded
> below were therefore most likely such fallbacks, not text-to-video output (not re-verified
> frame by frame). What this run does prove is unchanged: the MuseStudio pipeline end to end
> against the real gateway. The byte-identical clips noted below are consistent with the agent
> reusing its own fallback output. Neither the gateway nor MuseStudio can detect the fallback yet.

- **Probe date:** 2026-10-26 (local time UTC+7; reports 08:06Z, 08:12Z and 08:17Z).
- **Test:** `apps/studio-web/e2e-real/real-flow.spec.ts`, started with
  `scripts/ui_e2e_real.sh live --yes-spend`. Playwright drives Chromium through the studio-web
  production build (`vite preview`); there is **no API mocking** (`page.route`/`routeFromHAR` are
  replaced by functions that throw, and the spec sources are grepped for them). The orchestrator
  API, an ARQ worker, Redis, SQLite and FFmpeg are real, in separate processes.
- **Gateway:** personal muse2api checkout `1bd4451` (+ one uncommitted `config.py` change to the
  browser profile path, no effect on generation), browser driver (Chrome 155, headless), one real
  muse.ai account, `MUSE2API_VIDEO_TIMEOUT=1200`. Stopped after the runs.
- **Run by** the coding assistant at the repository owner's explicit request and cost
  acceptance. The gateway key was read from its key file into the process environment only; it
  was typed into the Connections form by the test (no screenshot/trace/video while it is on
  screen). A scan of every report, stack log and run log for the key found no occurrence.

## What the test does (all through the UI)

a. enters the admin token in the session menu; b. creates a `muse2api` connection (name, base
URL, API key), runs "Test & probe" (healthy, 12 models listed in the snapshot); c. creates a 16:9
project; d. pastes a one-shot script, imports it, applies the draft, sees the scene, shot and
Story Bible; e. opens generation setup (connection, `muse-video`, 4 s, 16:9), checks the G
hotkey is inert while typing, generates, confirms the dialog (provider/model named), watches the
take arrive **without a page reload**, plays it (`readyState` 4, 1920x1080, 4 s) and sees it
selected; f. queue drawer and page show the task succeeded; g. Dựng: assembles the sequence,
trims the end by 0.5 s, saves ("Khớp bản đã lưu", 3.5 s of 4 s); h. Xuất: exports 1280x720 at
30 fps, waits in the UI for "Thành công", loads the preview on demand, downloads the MP4 through
the UI; i. ground truth through the API and read-only SQLite; proof step.

## Results

| Run | Prompt | Result | Notes |
| --- | --- | --- | --- |
| A (08:06Z) | fixed | **passed** (51 s test, step e 40 s, 4 polls) | All ten steps; ground truth below. |
| B (08:12Z) | fixed + random tag | failed at step e | The take was generated (new gateway task) but the `<video>` element read black on its first sample (brightness 0); a later sample was bright. The assertion sampled once; the test now polls (trail `[0, 0, 57.4]` in run C). A test defect, not a product defect. The clip was not kept. |
| C (08:17Z) | fixed + random tag | **passed** (1.2 min, step e 59.9 s, 5 polls) | All ten steps; clip kept and hashed. |
| D (08:29Z) | **different subject** ("A blue whale swims slowly through a sunlit coral reef", scene "Coral reef") + tag | **passed** (2.5 min, step e 123.8 s, 7 polls) | All ten steps; clip kept and hashed; a **fresh generation** (see below). |
| E (10:35Z) | **different subject, after the defect fixes** ("A child flies a red kite on a sunny beach at midday", scene "Sunny beach") + tag | **passed** (3.3 min, step e 182.9 s, 8 polls, gateway `task_bf93fcaf602b4a62`) | All ten steps; fresh generation; first live run **with the parser fix** (see "Re-check after the fixes"). |

Run A ground truth (UI download equals backend asset byte for byte): one project, one shot, one
take (selected), assets exactly {clip, first frame, last frame, export}, connection `muse2api`
healthy and pointed at the live URL, task `succeeded` with `attempt_count: 1`, export succeeded,
MP4 downloaded through the UI: H.264 1280x720 30 fps 3.5 s, sha256
`2551caa0bee930cb2989124d1cb8ba37ea72c9bcf62d142d3a510b0e95e3c1dc`. The proof step asserts zero
5xx, the only 4xx being 401 before the token is entered and 404 for "no timeline yet", every key
endpoint present in the stack's own API log, and no uncaught page errors.

## Finding: the gateway returned the same video for different requests

| Submission | Gateway task id | Prompt | Generation time (UI runs: whole step e) | Clip sha256 |
| --- | --- | --- | --- | --- |
| API run 1 | `task_345f7d790c6a44a6` | fixed | 240.6 s | not kept |
| API run 2 | `task_8a73630142fe4a51` | fixed | 40 s | `3b684f62...6ecec`, 3,071,465 B |
| UI run A | `task_bfbbe330c5f74397` | fixed | 40 s | `3b684f62...6ecec`, 3,071,465 B |
| UI run B | `task_810c4f12dd874940` | fixed + tag | ~40 s | not kept |
| UI run C | `task_3fda755ff0bd4a9d` | fixed + tag `28cd57` | 59.9 s | `3b684f62...6ecec`, 3,071,465 B |
| UI run D | `task_7d9c2c08b2a543c1` | **whale / coral reef** + tag `950060` | 123.8 s | `f30fb06f...ba8ad4`, 1,550,421 B |

Three submissions with three different gateway task ids returned a **byte-identical file** (and
byte-identical first/last frames) for the fox prompt, including run C whose prompt carried a tag
the earlier runs did not have. Independent generations of a video model are not byte-identical,
and only the first submission took the 4+ minutes seen in the 2026-10-23 evidence. So the fox
runs after the first were **replays of an existing asset**, not fresh generations.

Run D settled what the gateway does with a genuinely different request. With a different
subject and scene (a blue whale in a coral reef) the result was a **different file** (1,550,421 B,
H.264 1920x1080 30 fps 4.000 s, 120 frames), the task took 123.8 s, and three decoded frames
(0, 60, 110) show a blue whale swimming through a sunlit coral reef with light shafts from the
surface, matching the prompt. Hence:

- Real generation through this gateway **does work end to end** and was exercised by run D.
- For the **same subject**, the provider side returned the same stored video even when only a
  suffix of the compiled prompt changed (a random tag). The cache or replay is keyed on something
  coarser than the full prompt text. This evidence does not say whether it lives in muse.ai or in
  the gateway/browser driver, nor whether the replayed submissions consumed quota.
- A test that wants a fresh generation must vary the **subject**, not just add a tag.
  `UI_E2E_SHOT_ACTION` and `UI_E2E_SCENE` (UI test) change the subject and the scene title; the
  default stays the fox so routine runs are cheap replays.

Run D ground truth (UI run, same ten steps): one project, shot, take; assets exactly
{clip, first frame, last frame, export}; connection `muse2api` healthy at the live URL; task
`succeeded` with one attempt; MP4 downloaded through the UI equals the backend asset byte for
byte. No uncaught page errors, zero 5xx.

## Re-check after the fixes (run E, 2026-10-26 10:35Z, real gateway, real muse.ai)

Run E repeated the full UI flow against the live gateway after the defects below were fixed
(`1e528abf...007256`, 499,704 B, H.264 1920x1080 30 fps 120 frames 4.000 s; a new file, unlike
any earlier clip). The Prompt panel read "Environment: Sunny beach." (no "rainy night", no
"Anchors: key environment for ..."). Three decoded frames (0, 60, 110) show a child in a straw
hat and yellow shirt flying a red kite on a **sunny daytime beach** under a blue sky with clouds,
in the project's anime style. The earlier runs, in contrast, always produced a rainy-night
scene because the parser forced it. The enqueue banner no longer stayed on "queued", and the
Deliver heading showed the selected export format. Ground truth, byte-for-byte download
comparison and the proof step passed as in run A.

## Product defects observed through the UI (details and screenshots in the run reports)

> **Status (2026-10-26, after this run):** defects 1-5 below were fixed the same day and re-checked in
> the real-browser test against the real backend with the offline fake gateway (screenshots of
> the Prompt panel, Deliver heading and poster): the parser no longer invents scene lighting
> (ADR-015), the enqueue banner follows the live task state, the first-take hint is hidden while a
> task is active, the Deliver heading shows the selected export format, and clip posters use the
> first frame. The fixes were not re-run against the live gateway.

1. **Invented scene style and lighting.** `services/script_parser.py:197-204` hard-codes
   `time_of_day="rainy night"` and `lighting="cinematic rim light"` for every scene, and the
   project style defaults to `2d_anime_cinematic`. The compiled prompt shown in the Shot stage
   reads "Style: 2d_anime_cinematic ... Environment: Snow forest, rainy night" although the script
   says only "A red fox runs through fresh snow". The delivered video is an anime night scene.
2. **Stale enqueue banner.** `features/shot-board/components/shot-generate-confirm.tsx:122-129`
   keeps "Đã đưa tác vụ video vào hàng đợi ... (trạng thái: queued)" with the raw enum after the
   task succeeded and the take is shown.
3. **Clip frame is the take's last frame.** `timeline-editor-page.tsx:250,253` and
   `deliver-page.tsx:134,137` use `last_frame_asset_id` for the clip viewer and the Deliver
   reference frame, so "Clip #1 · bắt đầu 00:00:00:00" shows the frame at ~3.97 s.
4. **Stale hint while generating** (`shot-take-review.tsx:502-504`): "Bấm Sinh take để tạo take
   đầu tiên" stays while the first take is being generated.
5. Deliver heading shows the sequence settings (1920x1080 · 24 fps) while the export options
   selected below are 1280x720 · 30 fps.

## Limitations

- One shot, one take, one account, viewport 1440x900, SQLite, one worker, no crash/restart.
- Text-to-video only; first-frame conditioning and frame chaining not exercised.
- The explicit "select take" button was never clicked: the backend selects the first take
  automatically.
- Video quality and prompt adherence were judged by eye on a few frames. Fresh generation was
  shown by run D only; the style and lighting still came from the parser defaults (defect 1).
- The test reads the admin token from the UI session only; a reload logs the user out by design.
- Seven real submissions were made on 2026-10-26 in total (two through the API test, five through
  the UI test); the fox replays may not have consumed quota, the first fox run, the whale run and
  the kite run did generate.
- No capability-matrix row was changed by this file.
