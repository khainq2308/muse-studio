import { afterEach, describe, expect, it } from "vitest";
import { formatBytes } from "@/features/system-ops/format";
import { changeLanguage } from "@/lib/i18n";

afterEach(() => changeLanguage("vi"));

describe("formatBytes", () => {
  it("formats sizes with the active locale's decimal separator", async () => {
    await changeLanguage("vi");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1,5 KB");
    expect(formatBytes(5 * 1024 * 1024 + 512 * 1024)).toBe("5,50 MB");
    await changeLanguage("en");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024 + 512 * 1024)).toBe("5.50 MB");
  });
});
