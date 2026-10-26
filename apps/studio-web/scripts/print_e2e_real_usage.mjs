// `npm run test:e2e:real` only explains how to run the real-backend browser test: it needs the
// real stack (API + ARQ worker + Redis + FFmpeg + a muse2api gateway), which the repository script
// starts and tears down. Running `playwright test` directly would fail without that stack.
console.log(
  [
    "The real-backend browser E2E (no API mocking) needs the real stack. From the repository root run:",
    "",
    "  scripts/ui_e2e_real.sh offline                  free: in-process fake gateway serving a real MP4",
    "  scripts/ui_e2e_real.sh live --yes-spend         PAID: a real muse2api gateway (see ops/MUSE2API_LIVE_CHECK.md)",
    "",
    "Reports and screenshots: apps/orchestrator/.live-e2e-reports/<UTC>-ui-<mode>/",
  ].join("\n"),
);
