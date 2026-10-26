import type { Page, Request, Response } from "@playwright/test";
import type { UiReport } from "./report";

/** `/api/v1/projects/proj_ab12cd34ef/shots` -> `/api/v1/projects/{id}/shots` (ids only, no query). */
export function normalizePath(pathname: string): string {
  return pathname.replace(/\/[a-z]{2,5}(?:_[a-z]{1,4})?_[0-9a-f]{6,}(?=\/|$)/g, "/{id}");
}

export function isApiPath(pathname: string): boolean {
  return pathname.startsWith("/api/") || pathname === "/healthz" || pathname === "/readyz";
}

export interface SeenApiRequest {
  method: string;
  path: string;
  status: number;
  step: string;
  tokenEntered: boolean;
}

/**
 * Records what the page sends and receives: method, normalized path and status only. Bodies and
 * headers are never read. Also keeps every http(s) origin the page talked to, so the test can
 * prove all traffic went to the vite preview origin (no mock server, no direct API origin).
 */
export class NetworkRecorder {
  readonly api: SeenApiRequest[] = [];
  readonly origins = new Set<string>();
  readonly failed: { method: string; path: string; reason: string }[] = [];
  mainFrameNavigations = 0;
  step = "boot";
  tokenEntered = false;

  constructor(
    page: Page,
    private readonly report: UiReport,
  ) {
    page.on("request", (request: Request) => {
      const url = new URL(request.url());
      if (url.protocol === "http:" || url.protocol === "https:") this.origins.add(url.origin);
    });
    page.on("response", (response: Response) => {
      const url = new URL(response.url());
      if (!isApiPath(url.pathname)) return;
      const method = response.request().method();
      const normalized = normalizePath(url.pathname);
      this.api.push({
        method,
        path: normalized,
        status: response.status(),
        step: this.step,
        tokenEntered: this.tokenEntered,
      });
      this.report.recordRequest(method, normalized, response.status());
    });
    page.on("requestfailed", (request: Request) => {
      const url = new URL(request.url());
      if (!isApiPath(url.pathname)) return;
      this.failed.push({
        method: request.method(),
        path: normalizePath(url.pathname),
        reason: request.failure()?.errorText ?? "unknown",
      });
    });
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) this.mainFrameNavigations += 1;
    });
  }

  count(method: string, pathPattern: RegExp, statusPrefix = 2): number {
    return this.api.filter(
      (entry) =>
        entry.method === method &&
        pathPattern.test(entry.path) &&
        Math.floor(entry.status / 100) === statusPrefix,
    ).length;
  }
}
