import fs from "node:fs";
import path from "node:path";

/**
 * Evidence writer of the real-backend browser test: report.md + report.json.
 *
 * Only whitelisted facts are recorded (step names, durations, screenshot paths, request method +
 * normalized path + status counts, console error texts, defects/observations). Request and
 * response bodies and headers are never captured. Every string is scrubbed of the known secrets
 * and of bearer / `sk-` tokens before it reaches disk.
 */
export interface StepRecord {
  name: string;
  status: "passed" | "failed";
  seconds: number;
  screenshot: string | null;
  error?: string;
}

export interface RequestCount {
  method: string;
  path: string;
  status: number;
  count: number;
}

export interface ConsoleEntry {
  type: string;
  text: string;
  step: string;
}

const BEARER = /\bbearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SK_TOKEN = /\bsk-[A-Za-z0-9_-]{8,}/g;

export class UiReport {
  readonly steps: StepRecord[] = [];
  readonly consoleEntries: ConsoleEntry[] = [];
  readonly defects: string[] = [];
  readonly observations: string[] = [];
  readonly data: Record<string, unknown> = {};
  private readonly requests = new Map<string, RequestCount>();
  private readonly secrets: string[] = [];
  private readonly startedUtc = new Date().toISOString();
  result: "passed" | "failed" = "failed";

  constructor(
    readonly mode: string,
    readonly dir: string,
  ) {
    fs.mkdirSync(path.join(dir, "screenshots"), { recursive: true });
  }

  addSecret(value: string | undefined): void {
    if (value && value.length >= 4) this.secrets.push(value);
  }

  scrub(text: string): string {
    let out = text;
    for (const secret of this.secrets) out = out.split(secret).join("***");
    return out.replace(BEARER, "Bearer ***").replace(SK_TOKEN, "sk-***");
  }

  recordRequest(method: string, normalizedPath: string, status: number): void {
    const key = `${method} ${normalizedPath} ${status}`;
    const existing = this.requests.get(key);
    if (existing) existing.count += 1;
    else this.requests.set(key, { method, path: normalizedPath, status, count: 1 });
  }

  requestCounts(): RequestCount[] {
    return [...this.requests.values()].sort((a, b) =>
      `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`),
    );
  }

  defect(message: string): void {
    this.defects.push(message);
  }

  observe(message: string): void {
    this.observations.push(message);
  }

  toJson(): Record<string, unknown> {
    return {
      mode: this.mode,
      result: this.result,
      started_utc: this.startedUtc,
      finished_utc: new Date().toISOString(),
      steps: this.steps,
      api_requests: this.requestCounts(),
      console: this.consoleEntries,
      defects: this.defects,
      observations: this.observations,
      ...this.data,
    };
  }

  toMarkdown(): string {
    const lines: string[] = [
      `# Browser E2E report (${this.mode})`,
      "",
      `- Result: **${this.result}**`,
      `- Started (UTC): ${this.startedUtc}`,
      "",
      "## Steps",
      "",
      "| # | Step | Status | Seconds | Screenshot |",
      "| --- | --- | --- | --- | --- |",
      ...this.steps.map(
        (step, index) =>
          `| ${index + 1} | ${step.name} | ${step.status} | ${step.seconds} | ${step.screenshot ?? "-"} |`,
      ),
    ];
    const failed = this.steps.filter((step) => step.error);
    if (failed.length > 0) {
      lines.push("", "## Failures", "");
      for (const step of failed) lines.push(`- ${step.name}: ${step.error}`);
    }
    const counts = this.requestCounts();
    const total = counts.reduce((sum, entry) => sum + entry.count, 0);
    lines.push(
      "",
      `## /api requests seen by the page (${total}; method, path, status only)`,
      "",
      "| Method | Path | Status | Count |",
      "| --- | --- | --- | --- |",
      ...counts.map((e) => `| ${e.method} | ${e.path} | ${e.status} | ${e.count} |`),
    );
    lines.push("", `## Console errors / page errors (${this.consoleEntries.length})`, "");
    if (this.consoleEntries.length === 0) lines.push("None.");
    for (const entry of this.consoleEntries) {
      lines.push(`- [${entry.type}] during "${entry.step}": ${entry.text}`);
    }
    lines.push("", `## Defects (${this.defects.length})`, "");
    if (this.defects.length === 0) lines.push("None recorded by the test.");
    for (const item of this.defects) lines.push(`- ${item}`);
    lines.push("", `## Observations (${this.observations.length})`, "");
    if (this.observations.length === 0) lines.push("None.");
    for (const item of this.observations) lines.push(`- ${item}`);
    const extra = Object.keys(this.data);
    if (extra.length > 0) {
      lines.push("", "## Ground truth and details", "", "```json");
      lines.push(JSON.stringify(this.data, null, 2), "```");
    }
    return lines.join("\n") + "\n";
  }

  write(): { md: string; json: string } {
    fs.mkdirSync(this.dir, { recursive: true });
    const md = path.join(this.dir, "report.md");
    const json = path.join(this.dir, "report.json");
    fs.writeFileSync(md, this.scrub(this.toMarkdown()), "utf8");
    fs.writeFileSync(json, this.scrub(JSON.stringify(this.toJson(), null, 2)) + "\n", "utf8");
    return { md, json };
  }
}
