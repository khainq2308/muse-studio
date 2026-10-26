# Provider capability evidence

Do not mark a row in docs/MUSE2API_CAPABILITY_MATRIX.md as verified unless an evidence artifact exists here.

For each real-instance probe, commit an evidence Markdown file (for example, docs/evidence/muse2api/2026-10-18-model-list.md) containing:

- Probe date in ISO format (YYYY-MM-DD).
- Provider instance identity/version, with host secrets and API keys redacted.
- Exact endpoint/method and non-sensitive request parameters.
- Observed status, response shape, and a redacted response excerpt or sanitized probe output.
- Whether the behavior was repeated, plus timeouts/failures and known limitations.
- The associated capability-matrix row.

## Live full-pipeline reports

`scripts/live_e2e.sh live --yes-spend` (or the manual workflow `.github/workflows/live-e2e.yml`) writes `report.md` + `report.json` to `apps/orchestrator/.live-e2e-reports/<UTC timestamp>-live/` (git-ignored; `LIVE_E2E_REPORT_DIR` overrides it). The report is raw material, **not** evidence by itself and is never committed. After a passing run, write a dated file by hand in the `muse2api` evidence folder, named `<ISO date>-full-pipeline-live.md`, containing:

- the probe date (report `date_utc`), the orchestrator SHA and dirty flag, and the gateway commit/version and driver (report `gateway_readyz`, plus `git log -1` of the muse2api checkout);
- the request parameters (`model`, `duration: 4`, `size: 16:9`, payload profile `www222fff`) and that the shot was text-to-video;
- the observed task outcome (`attempt_count`, `poll_count`), the per-stage timings, requested vs actual clip duration and the ffprobe summaries of the clip and of the export, byte sizes and sha256 values, as copied from the report;
- failures, retries and limitations (one account, one run, first-frame conditioning not exercised).

Read the report and your file for keys, cookies, account ids and full URLs before committing. Only an artifact of this kind, reviewed by a human, can back a `verified` row; `report.md` alone cannot, and a run with the offline fake gateway proves nothing about muse.ai.

Never commit access tokens, authorization headers, cookies, full proxy URLs with credentials, or unredacted provider responses. If the real instance cannot be probed, keep the status as unverified or mock-only.

scripts/check_docs_sync.py requires a verified row to contain an ISO date and a path under docs/evidence/ that exists. This structural check cannot establish that evidence is genuine; a reviewer must inspect the artifact before approving a status change.
