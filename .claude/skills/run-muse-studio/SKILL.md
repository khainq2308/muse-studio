---
name: run-muse-studio
description: Start, run and drive MuseStudio (orchestrator API + Studio Web) locally and check a UI change in a real browser. Use when asked to run or launch the studio, open a screen such as Character DNA or the Shot board, take a screenshot, click through a flow, or verify a frontend/backend change on real data without spending provider credits.
---

# Run and drive MuseStudio

Drive it in two steps: `.agents/skills/run-muse-studio/stack.sh start` brings up a throwaway stack
(current orchestrator code on :8010 against a **copy** of the dev SQLite DB, Vite on :5174, a
temporary Redis container on :6380), then `.agents/skills/run-muse-studio/driver.cjs` clicks
through the UI in headless Chromium and saves screenshots. All paths are relative to the repo
root. Verified on macOS (Docker Desktop, Python venv, Node from `apps/studio-web`).

Safety: no ARQ worker runs, and the driver aborts every non-GET `/api` request in the browser
(provider-spending routes are aborted even with `MUSE_ALLOW_WRITES=1`). Nothing is generated or
spent, and the real `apps/orchestrator/musestudio_dev.db` is never written.

## Prerequisites

Docker running (for Redis), `apps/orchestrator/.venv` and `apps/studio-web/node_modules`
(Playwright + Chromium come with the web e2e setup). Check with:

```bash
PATH="$PWD/apps/orchestrator/.venv/bin:$PATH" bash scripts/doctor.sh
```

## Run (agent path)

```bash
bash .agents/skills/run-muse-studio/stack.sh start      # prints "ready: http://127.0.0.1:5174" and the project ids
node .agents/skills/run-muse-studio/driver.cjs \
  "goto:/projects/proj_313fc028c7/character-dna?character=char_conan_edogawa" \
  waitfor:character-dna-page shot:dna-sheet click:mode-btn-lineup shot:dna-lineup url
bash .agents/skills/run-muse-studio/stack.sh stop       # kills :5174/:8010, removes the Redis container
```

Screenshots land in `$TMPDIR/muse-studio-shots/<name>.png` (override with `MUSE_SHOTS_DIR`);
on a failed step the page is saved as `FAILED.png`. **Open the screenshots and look at them.**
Logs and the DB copy are in `$TMPDIR/muse-studio-run/`. Each run ends with a report of console
errors, HTTP >= 400 responses and blocked requests; exit code 1 means a step failed or the page
threw.

| step | what it does |
|---|---|
| `goto:<path>` | open `http://127.0.0.1:5174<path>`, wait for network idle |
| `click:<testid>` | click `[data-testid=<testid>]` |
| `button:<regex>` / `link:<regex>` | click the first button / link whose accessible name matches |
| `fill:<css>=<text>` / `select:<css>=<value>` | type into an input / choose an option |
| `press:<key>` | keyboard key, e.g. `press:Escape` |
| `waitfor:<testid>` | wait until visible (15 s) |
| `wait:<ms>` | sleep |
| `shot:<name>` | viewport screenshot (1440x900) |
| `text:<testid>` | print the element's text |
| `url` | print the current URL |

Flows that were driven with it:

```bash
# Shot board: the first-frame batch dialog lives in the Storyboard view, not in Focus.
node .agents/skills/run-muse-studio/driver.cjs "goto:/projects/proj_313fc028c7/shot-board" \
  button:Storyboard click:first-frame-batch-open waitfor:first-frame-batch \
  shot:shot-first-frame-batch text:first-frame-batch-progress

# A rule delete confirmation, cancelled.
node .agents/skills/run-muse-studio/driver.cjs \
  "goto:/projects/proj_313fc028c7/character-dna?character=char_conan_edogawa" \
  waitfor:character-dna-page click:inspector-tab-qc "button:^Xóa quy tắc: CONAN_FACE$" \
  shot:rule-delete-confirm button:^Hủy$

# Clicking a paid action is safe: the POST is blocked and the dialog shows the network error.
node .agents/skills/run-muse-studio/driver.cjs \
  "goto:/projects/proj_313fc028c7/character-dna?character=char_conan_edogawa" \
  waitfor:character-dna-page "button:Tạo Sheet AI" "button:^Tạo 1 ảnh$" wait:800 shot:dna-sheet-blocked
```

List projects and characters straight from the API while the stack is up:

```bash
curl -s "http://127.0.0.1:5174/api/v1/projects?limit=50"
curl -s "http://127.0.0.1:5174/api/v1/projects/proj_313fc028c7/story-bible"
```

Options: `MUSE_KEEP_DB=1` keeps the DB copy across `start` (otherwise it is re-copied),
`MUSE_API_PORT` / `MUSE_WEB_PORT` / `MUSE_REDIS_PORT` move the ports, `stack.sh status|restart`.
Frontend edits hot-reload; backend edits need `stack.sh restart`.

## Test

```bash
bash scripts/test.sh web    # vitest + Playwright e2e against mocked API
```

## Gotchas

- **Port 8000 may belong to another project** (here a Docker container of an unrelated app
  answered `{"detail":"Not Found"}`), which is why the stack uses :8010 and points Vite at it
  with `ORCHESTRATOR_PROXY_TARGET`. Vite's own default proxy target is :8000.
- **The orchestrator will not start without Redis**: it logs `redis connection error
  localhost:6379 ... N retries remaining` five times and exits with code 3. `stack.sh` starts
  `redis:7-alpine` as `muse-run-redis` on :6380 and passes `REDIS_URL`.
- **The UI defaults to Vietnamese**, so button/link regexes need the Vietnamese labels
  (`Tạo Sheet AI`, `Hủy`, `Xóa quy tắc: <ID>`); test ids are language-independent, prefer them.
- **The Shot board opens in Focus view**; `first-frame-batch-open` only exists after
  `button:Storyboard`.
- **DNA editor fields** have ids `dna-field-<path with non-word characters as ->`, e.g.
  `fill:#dna-field-identity-visual_age=8`. The editor keeps the draft; nothing is saved because
  the save POST is blocked.
- **A blocked request is a network failure to the app**: the browser console logs
  `Failed to load resource: net::ERR_FAILED` (expected) and the UI shows its "could not reach
  the studio server" message.
- **The dev DB copy has real data but no worker**: job lists, first frames and references from
  earlier runs are there; queued work never runs.
- **Compound shell commands with `$(...)` are refused by the repo's Bash guard hook**
  (`agent-guard:dynamic-shell`); keep such logic inside `stack.sh` instead of one-liners.

## Troubleshooting

- **`port 8010 is already in use`** from `stack.sh start`: a previous stack is still up; run
  `bash .agents/skills/run-muse-studio/stack.sh stop`.
- **`orchestrator did not come up`**: read the printed log tail; a Redis error means Docker is
  not running.
- **`[step failed] ... Timeout 10000ms exceeded`** in the driver report: the element is not on
  the current view (see the Storyboard gotcha); open `FAILED.png`.
