# Full pipeline live run (script -> real muse.ai video -> take -> timeline -> MP4) - 2026-10-26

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

- **Probe date:** 2026-10-26 (local time UTC+7; reports dated 2026-10-26T07:04Z and 07:11Z).
- **Test:** `apps/orchestrator/tests/test_pipeline_e2e.py::test_full_pipeline_generates_assembles_and_exports_real_video`
  in live mode, started with `scripts/live_e2e.sh live --yes-spend`. The run was started by the
  coding assistant at the repository owner's explicit request; the gateway key was read from the
  gateway's key file into the process environment only (never printed, never in argv). A scan of
  the reports and run logs for the key found no occurrence.
- **MuseStudio:** `22a6c6c` (`main` after the merge of PR #102) plus the then-uncommitted live
  harness changes (this test, its runner and docs); report flag `dirty: true`.
- **Gateway:** personal muse2api checkout at `1bd4451` (upstream `949f326` + first-frame driver
  patch, `/readyz` capability, operator replies, task cancel), **browser driver** (Google Chrome
  155, headless), one real muse.ai account (`accounts.available: 1`), started with
  `MUSE2API_VIDEO_TIMEOUT=1200`. That checkout had one **uncommitted** change in
  `src/muse2api/config.py` (`Settings.profile_dir` now resolves the browser profile path; no
  effect on request handling or generation). The gateway was stopped after the run.
- **Flow (public HTTP API + real ARQ worker + real Redis, separate processes, SQLite):** project ->
  `muse2api` connection (probe healthy) -> script import (one shot, "A red fox runs through fresh
  snow", 4 s) -> `POST /api/v1/queue/tasks` (`muse-video`) -> worker dispatch/poll/download through
  `Muse2ApiAdapter` -> take + asset + extracted first/last frames -> select take -> timeline
  assemble -> export -> ffprobe of every media file. Payload profile `www222fff`, size `16:9`,
  **text-to-video** (the shot has no conditioning frame).

## Run 1 - harness failure after a successful generation

| Item | Observation |
| --- | --- |
| Generation | The task succeeded after 240.6 s (9 polls, one dispatch) and the generation assertions passed (one dispatch, result asset and take present). |
| Result | The test reported **failed**: the post-success check "no pending step jobs within 15 s" timed out. |
| Cause | The per-minute recovery cron scheduled a step job (`found: 1, scheduled: 1`) while the final step was still downloading (task row still `running`). That job is stale (schedule token) and was deferred by the poll backoff (about 60 s against a real gateway). The assertion window was tuned for the offline fake (0.5 s polls). |
| Consequence | Product behaviour was correct; the harness was wrong. The harness also deleted its throwaway media root, so this first paid video was discarded. |
| Fix | The live wait is now 150 s and the test additionally asserts the finished task stays `succeeded` with `attempt_count == 1`; in live mode generated media is copied into the report directory as soon as it is downloaded. |

## Run 2 - passed (1 passed in 45.97 s)

| Stage | Seconds |
| --- | --- |
| generation (dispatch, 4 polls, download, frame extraction) | 40.1 |
| verify take media | 0.13 |
| select take / assemble timeline | 0.005 / 0.011 |
| export (1920x1080, 24 fps) | 2.58 |
| verify export | 0.32 |

| Artifact | ffprobe | Bytes | sha256 |
| --- | --- | --- | --- |
| Generated clip | H.264, 1920x1080, 30 fps, 120 frames, 4.000 s, no audio | 3,071,465 | `3b684f6233fd91f04904d9f9fe3c0784820ab9908ddd67d81acd327789a6ecec` |
| First / last frame (PNG, valid CRC) | 1920x1080 each | 2,740,850 / 2,820,911 | recorded in the report |
| Exported MP4 | H.264, 1920x1080, 24 fps, 4.0 s, one (silent) audio stream | 1,806,580 | `53835e5a323f9c0bf02b5f9ba5a76ac5a65c159b2e2470d1e1b93479df360a53` |

Observed: exactly one dispatch (`attempt_count: 1`), exactly one take and one video asset, the
recorded sha256 equals the sha256 of `GET /api/v1/assets/{id}/download`, the connection is
`muse2api` pointed at the live URL (never `mock`), and no placeholder or zero-byte media exists
among the four assets (clip, two frames, export). Three frames of the clip (frames 0, 60, 110)
were looked at by a person: an animated red fox running through a snowy conifer forest, with
motion progressing across the frames, consistent with the prompt.

## Why run 2 was fast - superseded by a later finding

At the time this section said the difference between run 1 (240 s) and run 2 (40 s) was not
explained. Later runs the same day (see `2026-10-26-ui-full-flow-live.md`) returned a
**byte-identical clip** (same sha256 and size, same first/last frames) for different gateway task
ids and even for a prompt with a different suffix. The most likely reading is that run 2 (and the
runs after it) did not exercise a fresh generation: the gateway/muse.ai served an existing asset.
Run 1 is the only fox submission known to have taken the full generation time, and its clip was
not kept. A later UI run with a genuinely different subject (a blue whale) produced a different
file after 123.8 s, so real generation does work; see the UI evidence file. Treat the passing
result of run 2 as proof of the MuseStudio pipeline and of real media handling, not of fresh
generation.

## Limitations

- One shot, one account; two submissions were made in this run set and, as explained above, only
  run 1 is known to have been a fresh generation (its clip was discarded).
- Text-to-video only. First-frame conditioning and frame chaining through this gateway were **not**
  exercised, and the 2026-10-23 evidence says first-frame is not applied at the pinned driver.
- Prompt adherence was judged by eye on three frames, not measured.
- SQLite and a single worker process; no worker crash/restart, no Redis outage, no PostgreSQL.
- The exported MP4 carries a silent audio track by design (the exporter does not render clip audio).
- Provider cancel behaviour was not exercised (no task needed cancelling).
- Associated capability-matrix rows: none changed by this file. It supports the end-to-end claim
  "script to exported MP4 with a real muse.ai video" for text-to-video only.
