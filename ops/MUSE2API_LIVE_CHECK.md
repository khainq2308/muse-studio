# Live check against a real muse2api gateway

Use this runbook to turn the `mock-only` rows of
[docs/MUSE2API_CAPABILITY_MATRIX.md](../docs/MUSE2API_CAPABILITY_MATRIX.md) into dated
evidence from a real muse.ai account. CI only exercises the gateway's mock driver
(job `muse2api-contract`), which proves the request/response contract but not real media.

The operator runs every step that touches credentials. Never paste muse.ai cookies,
gateway keys or provider tokens into chats, tickets, commits or logs.

## 1. Start muse2api with the browser driver

In the muse2api checkout (the private personal repository khainq2308/muse2api, which is
upstream `949f326` plus the first-frame driver patch, the `/readyz` `video_first_frame`
capability from `0f76005` and later work; without the patch muse.ai ignores the first frame;
add `MUSE2API_CONTRACT_EXPECT_FIRST_FRAME=1` to the test command below to assert the
capability; check `git log -1` and
re-run the contract tests if you upgrade):

```bash
cd ../muse2api
source .venv/bin/activate
# In muse2api's own .env (never commit it):
#   MUSE2API_DRIVER=browser
#   MUSE2API_HEADLESS=true      # false to watch the browser while debugging
# Google Chrome at /Applications/Google Chrome.app is detected automatically.
python -m muse2api               # http://127.0.0.1:18610
```

If `MUSE2API_API_KEY` is empty, the gateway writes a generated key to `data/api_key`.

## 2. Import a muse.ai account

Export the cookies `hatch_sess`, `hatch_gw`, `hatch_vml` and `hatch_native_auth_device`
from a browser logged in to muse.ai, then import them through the gateway Admin API
from your own terminal (`POST /admin/accounts`, see the muse2api README). Confirm with
`GET /readyz` that `accounts.available` is at least 1.

## 3. Run the contract tests against the real driver

From this repository (keys are read from your shell, not typed into files):

```bash
cd apps/orchestrator
export MUSE2API_CONTRACT_URL=http://127.0.0.1:18610
export MUSE2API_CONTRACT_KEY="$(cat ../../../muse2api/data/api_key)"   # or your configured key
MUSE2API_CONTRACT_REQUIRE=1 MUSE2API_CONTRACT_REQUIRE_MP4=1 MUSE2API_CONTRACT_TIMEOUT=900 \
  REQUIRE_FFMPEG=1 PYTHONPATH=../media-engine \
  .venv/bin/python -m pytest -q -rs tests/test_muse2api_contract.py
```

`MUSE2API_CONTRACT_REQUIRE_MP4=1` additionally requires the downloaded video to decode
with ffprobe. One run creates one paid video and one image on the account. The video
test sends a real 1280x720 first frame (image-to-video), which is slower than
text-to-video; if the gateway reports `upstream_timeout`, raise `MUSE2API_VIDEO_TIMEOUT`
in muse2api's `.env` (default 600 s) and avoid running other videos on the same account
at the same time.

## 4. Record the evidence

Only after a passing run, update the matching matrix rows to `verified`, with the date,
the muse2api commit, the driver (`browser`) and what was observed. Visual first-frame
conditioning still needs a human to compare the video's first frame with the input;
keep that row `unverified` until someone has checked it.

## 5. Full pipeline live E2E

Sections 1-4 prove the adapter against the gateway. This section proves the whole product
flow with a real, paid video: `apps/orchestrator/tests/test_pipeline_e2e.py` drives the real
HTTP API and a real ARQ worker (two processes on a throwaway SQLite and a throwaway Redis):

1. create project, create a real `muse2api` connection and probe it (`/healthz`, `/readyz`, `/v1/models`);
2. import a one-shot script (`Duration: 4`) and enqueue ONE video task;
3. the worker dispatches `POST /v1/videos`, polls `GET /v1/videos/{id}` and downloads `result.url`
   through the real `Muse2ApiAdapter`, ffprobe-verifies the MP4 and extracts the first/last
   boundary frames (PNG);
4. select the take, assemble the timeline, export an MP4 with real FFmpeg and ffprobe it.

The same test body runs offline in CI (job `arq-e2e`) against an in-process fake gateway that
serves a real ffmpeg-made MP4 (the gateway's own mock driver returns non-playable placeholder
bytes, which a negative-control test proves are rejected). **The live mode has not been run
yet: until someone runs it and commits an evidence file, nothing here is verified against
muse.ai.**

### Cost and safety

- One run creates exactly **one paid text-to-video** (4 s, one shot) on **one account**: no image
  generation, no frame chaining, no retries beyond what the worker does by itself. Expect about
  4-10+ minutes. Do not run other videos on the same account at the same time.
- A live run is refused (non-zero exit, nothing started) unless `MUSE2API_LIVE_URL`,
  `MUSE2API_LIVE_KEY` **and** `MUSE2API_LIVE_CONFIRM_SPEND=1` (or `--yes-spend`) are all set. It
  is never silently skipped or downgraded to offline.
- The key is read from the environment only: never an argument, never echoed, never written to the
  report, logs or exception text (it is redacted), and the API/worker child processes do not
  inherit it from the environment (it reaches the API only through `POST /connections`, encrypted
  at rest).
- If the task goes `awaiting_input`, ends failed, or exceeds `MUSE2API_LIVE_TIMEOUT`, the test
  cancels the task (stop paying) and fails with the redacted question/error text.

### Start the gateway

```bash
cd ../muse2api && source .venv/bin/activate
# In muse2api's own .env: MUSE2API_DRIVER=browser, MUSE2API_VIDEO_TIMEOUT=1200
python -m muse2api            # http://127.0.0.1:18610
curl -s http://127.0.0.1:18610/readyz   # accounts.available must be >= 1
```

`MUSE2API_VIDEO_TIMEOUT=1200` matters: the gateway default of 600 s ended a real run with
`upstream_timeout` (docs/evidence/muse2api/2026-10-23-live-contract.md).

### Run it locally (primary way)

```bash
# Free rehearsal of the same flow with the in-process fake gateway:
scripts/live_e2e.sh offline

# Paid run:
export MUSE2API_LIVE_URL=http://127.0.0.1:18610
export MUSE2API_LIVE_KEY="$(cat ../muse2api/data/api_key)"   # or your configured key
scripts/live_e2e.sh live --yes-spend
```

The script checks the orchestrator virtualenv, ffmpeg, ffprobe and docker, starts a throwaway
`redis:7-alpine` on a random free port (never your `127.0.0.1:6379`; the suite flushes its Redis
database) and removes it on exit, queries `${MUSE2API_LIVE_URL}/readyz` (no key) and refuses if
the gateway is unreachable, not ready or has `accounts.available < 1`, then runs pytest with
`PIPELINE_E2E_MODE=live` and prints where the report was written.

| Variable | Meaning |
|---|---|
| `MUSE2API_LIVE_URL`, `MUSE2API_LIVE_KEY` | Gateway base URL (no credentials/query) and key; required for `live`. |
| `MUSE2API_LIVE_CONFIRM_SPEND=1` | Same as `--yes-spend`; required for `live`. |
| `MUSE2API_LIVE_VIDEO_MODEL` | Video model id, default `muse-video`. |
| `MUSE2API_LIVE_TIMEOUT` | Seconds to wait for the video, default 1500 (60-7200). |
| `LIVE_E2E_REPORT_DIR` | Report directory, default `apps/orchestrator/.live-e2e-reports/<UTC timestamp>-<mode>/` (git-ignored). |

The API and worker processes of the test run with `MUSE2API_VIDEO_PAYLOAD_PROFILE=www222fff`
and `MUSE2API_VIDEO_SIZE=16:9`, the settings of the 2026-10-23 evidence run, and
`ENVIRONMENT=development`.

### Optional: GitHub Actions

`.github/workflows/live-e2e.yml` is `workflow_dispatch` only (secrets must never reach pull
requests, and every run costs money). It needs the secrets `MUSE2API_LIVE_URL` and
`MUSE2API_LIVE_KEY` in a GitHub environment named `live-e2e` (add required reviewers there) and
the input `confirm_spend` set to the literal `SPEND`. **The gateway URL must be reachable from
GitHub runners**: a gateway on `127.0.0.1` of a laptop is not. That needs a hosted gateway, a
tunnel, or a self-hosted runner, which is why the workflow is optional and the local script is
the primary way to run the live check. The report is uploaded as the `live-e2e-report` artifact.

### What the report contains

`report.md` and `report.json` in the report directory: UTC date, orchestrator git SHA (+ dirty
flag), mode, gateway host only, the public `/readyz` fields (driver, version, `accounts.available`;
never account ids or cookie data), model, requested vs actual clip duration, per-stage wall-clock
timings, ffprobe summaries (clip and export), byte sizes, sha256s and the task/take/asset/export
ids. No keys, cookies or full URLs. A failed run still writes a report with the redacted error.

### Turn a report into dated evidence

The report directory is git-ignored on purpose. After a passing live run, copy the facts into a
new hand-written file `docs/evidence/muse2api/<date>-full-pipeline-live.md` following
[docs/evidence/README.md](../docs/evidence/README.md): probe date, gateway commit/version and
driver (from the report's `/readyz` fields and `git log -1` in the muse2api checkout),
the request parameters (model, `duration: 4`, `size: 16:9`, profile `www222fff`), observed
timings and ffprobe results, failures and limitations. Review it for secrets, then reference it
from the capability-matrix rows it supports. Do not mark a row `verified` from the report alone.

### Known caveat: no first-frame conditioning

At the pinned gateway commit the browser driver does not apply a first frame (see the third-run
section of the 2026-10-23 evidence). The test therefore deliberately uses plain
**text-to-video for the first (only) shot**: no `image` field is sent, and the first/last frames
checked by the test are extracted from the generated video, not supplied. A passing run says
nothing about image-to-video or frame-chain continuity.

### The same flow through the browser UI (`scripts/ui_e2e_real.sh`)

`scripts/live_e2e.sh` drives the public HTTP API. `scripts/ui_e2e_real.sh` drives the **product
UI** in a real Chromium (Playwright) against the same kind of stack, with **no API mocking** (the
mocked specs in `apps/studio-web/e2e/` use `page.route()`; this one never does and fails if it
tries). It runs: admin token in the session menu, a `muse2api` connection typed into the form and
probed, a 16:9 project, script import and apply, generation setup, **Generate** (confirmation
dialog, the take arriving through UI polling without a reload, the `<video>` really decoding),
take selection, queue drawer and page, Edit (assemble, trim the clip end by 0.5 s, save), Deliver
(1280x720 at 30 fps export, preview, **download the MP4 through the UI**) and finally ground truth
through the API, read-only SQLite hashes, ffprobe and the gateway's own request log.

```bash
# Free rehearsal: in-process fake gateway serving a real ffmpeg-made MP4.
scripts/ui_e2e_real.sh offline

# Paid run (ONE ~4 s video, 4-10+ minutes): same guards as live_e2e.sh.
export MUSE2API_LIVE_URL=http://127.0.0.1:18610
export MUSE2API_LIVE_KEY="$(cat ../muse2api/data/api_key)"   # or your configured key
scripts/ui_e2e_real.sh live --yes-spend
```

It needs Docker (a throwaway `redis:7-alpine` on a random free port, always removed; never your
`127.0.0.1:6379`), ffmpeg/ffprobe, the orchestrator virtualenv and `apps/studio-web` dependencies
with the Playwright Chromium (`npx playwright install chromium`). `python -m tests.ui_stack`
starts the API and the ARQ worker and writes a JSON handoff with non-secret values only; Playwright
builds the frontend and serves `vite preview` on a loopback port, so the browser calls same-origin
`/api` and the preview proxies to the API. With an admin token configured the API's development
Host/Origin guard is inactive, so no product or CORS change is needed.

`live` refuses (exit 1, nothing started, nothing spent) without `MUSE2API_LIVE_URL`,
`MUSE2API_LIVE_KEY` and `--yes-spend`/`MUSE2API_LIVE_CONFIRM_SPEND=1`, or when the gateway's
`/readyz` is unreachable or reports `accounts.available < 1`. The gateway key never goes through
argv, the handoff file, the stack or the web server: it reaches only the Playwright process, which
types it into the connection form (live mode sets the field value without `fill()`, whose argument
Playwright would echo in logs), takes **no screenshot while the key is on screen**, and runs with
traces, video and failure screenshots **off**. If the task fails or waits for input, unfinished
tasks are cancelled to stop spending. Optional: `UI_E2E_LOCALE=en|vi` (the app defaults to
Vietnamese; the spec accepts both), `UI_E2E_REPORT_DIR`, `UI_E2E_WEB_PORT`,
`UI_STACK_FAKE_PROCESSING_POLLS` (offline only, default 2: keeps the generation visibly in flight).

**Fresh generation vs replay.** The default shot ("A red fox runs through fresh snow") is cheap to
repeat because muse.ai (or the gateway) replays a stored video for it: on 2026-10-26 three
submissions with different task ids and even a different prompt suffix returned a byte-identical
file in 40-60 s, while a different subject took 124 s and produced a different video. To force a
real generation set `UI_E2E_SHOT_ACTION` (one line, e.g. `A blue whale swims slowly through a sunlit
coral reef`) and `UI_E2E_SCENE` (e.g. `Coral reef`); the report keeps the clip and its sha256
(`generated_clip`) so two runs can be compared byte for byte. A random tag on the action is not
enough. See `docs/evidence/muse2api/2026-10-26-ui-full-flow-live.md`.

Reports go to `apps/orchestrator/.live-e2e-reports/<UTC>-ui-<mode>/` (git-ignored): `report.md` +
`report.json` (steps with durations and screenshot paths, every `/api` request the page made as
method + normalized path + status + count with **no bodies and no headers**, console errors, defects
and observations, ground truth), `screenshots/`, the downloaded `media/exported-via-ui.mp4` and the
redacted tail of the API/worker logs in `stack-logs/`. As with the API variant, **the live mode of
this UI test has not been run**; only the offline run exists until someone runs live and commits an
evidence file.
