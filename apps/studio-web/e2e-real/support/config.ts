import fs from "node:fs";
import path from "node:path";

/**
 * Run configuration of the real-backend browser test. Everything comes from the environment that
 * scripts/ui_e2e_real.sh exports and from the JSON handoff written by `python -m tests.ui_stack`.
 *
 * The handoff holds NON-secret values only. In live mode the gateway key is read from
 * MUSE2API_LIVE_KEY by the spec at the moment it is typed into the form; it never goes through
 * this module's data structures, the handoff, argv, the report or any screenshot.
 */
export type Mode = "offline" | "live";

export interface Handoff {
  mode: Mode;
  api_url: string;
  admin_token: string;
  gateway_url: string;
  control_url: string;
  media_root: string;
  db_path: string;
  /** Present in offline mode only: the key of the throwaway in-process fake gateway. */
  gateway_key?: string;
}

export const WEB_PORT = Number(process.env.UI_E2E_WEB_PORT ?? "4183");
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;

export function isLiveMode(): boolean {
  return (process.env.UI_E2E_MODE ?? "offline") === "live";
}

export function readHandoff(): Handoff {
  const file = process.env.UI_E2E_HANDOFF;
  if (!file) {
    throw new Error(
      "UI_E2E_HANDOFF is not set. This suite needs the real stack: run scripts/ui_e2e_real.sh offline.",
    );
  }
  const handoff = JSON.parse(fs.readFileSync(file, "utf8")) as Handoff;
  const expected: Mode = isLiveMode() ? "live" : "offline";
  if (handoff.mode !== expected) {
    throw new Error(`Handoff mode ${handoff.mode} does not match UI_E2E_MODE=${expected}.`);
  }
  return handoff;
}

export function reportDir(): string {
  const dir = process.env.UI_E2E_REPORT_DIR;
  if (!dir) {
    throw new Error("UI_E2E_REPORT_DIR is not set; use scripts/ui_e2e_real.sh.");
  }
  return path.resolve(dir);
}

/** Seconds allowed for one real generation to finish (live: MUSE2API_LIVE_TIMEOUT, default 1500). */
export function generationTimeoutSeconds(): number {
  if (!isLiveMode()) return 180;
  const raw = Number(process.env.MUSE2API_LIVE_TIMEOUT ?? "1500");
  return Number.isFinite(raw) && raw >= 60 ? raw : 1500;
}
