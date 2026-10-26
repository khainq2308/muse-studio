import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatDateTime, formatRelativeTime } from "@/lib/i18n/formatters";

/**
 * Runs in Asia/Ho_Chi_Minh (UTC+7, no DST) to prove that timestamps as the API emits them
 * (timezone-aware UTC, e.g. `2026-10-26T11:03:04.975599Z`) are shown in local time and that a
 * project created a moment ago reads as "now", not "7 hours ago".
 */
const previousTimeZone = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "Asia/Ho_Chi_Minh";
});

afterAll(() => {
  if (previousTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = previousTimeZone;
});

// The exact shape of `created_at`/`updated_at` returned by GET /api/v1/projects.
const JUST_CREATED = "2026-10-26T11:03:04.975599Z";

describe("API timestamps in a UTC+7 browser", () => {
  it("really runs in UTC+7", () => {
    expect(new Date(JUST_CREATED).getTimezoneOffset()).toBe(-420);
  });

  it("shows a project created seconds ago as now, not 7 hours ago", () => {
    const now = Date.parse(JUST_CREATED) + 20_000;
    expect(formatRelativeTime(JUST_CREATED, now, "vi")).toBe("bây giờ");
    expect(formatRelativeTime(JUST_CREATED, now, "en")).toBe("now");
    expect(formatRelativeTime(JUST_CREATED, now, "vi")).not.toMatch(/giờ trước/);
  });

  it("counts minutes from the real instant", () => {
    const now = Date.parse(JUST_CREATED) + 8 * 60_000;
    expect(formatRelativeTime(JUST_CREATED, now, "vi")).toBe("8 phút trước");
    expect(formatRelativeTime(JUST_CREATED, now, "en")).toBe("8 minutes ago");
  });

  it("shows the absolute time in local (UTC+7) wall-clock time", () => {
    const shown = formatDateTime(JUST_CREATED, { timeStyle: "short", hour12: false }, "en");
    expect(shown).toBe("18:03");
  });
});
