import { describe, expect, it } from "vitest";
import { formatSeconds } from "./formatters";

describe("formatSeconds", () => {
  it("uses the locale's decimal separator", () => {
    expect(formatSeconds(1.5, {}, "vi")).toBe("1,5 s");
    expect(formatSeconds(1.5, {}, "en")).toBe("1.5 s");
  });

  it("keeps at most two decimals and drops trailing zeros", () => {
    expect(formatSeconds(2, {}, "vi")).toBe("2 s");
    expect(formatSeconds(2.456, {}, "en")).toBe("2.46 s");
    expect(formatSeconds(0.1 + 0.2, {}, "en")).toBe("0.3 s");
  });

  it("honours explicit fraction digits and groups large values", () => {
    expect(formatSeconds(1.5, { minimumFractionDigits: 2 }, "vi")).toBe("1,50 s");
    expect(formatSeconds(1234.5, {}, "en")).toBe("1,234.5 s");
  });

  it("returns an empty string for missing or non-finite values", () => {
    expect(formatSeconds(null)).toBe("");
    expect(formatSeconds(undefined)).toBe("");
    expect(formatSeconds(Number.NaN)).toBe("");
    expect(formatSeconds(Number.POSITIVE_INFINITY)).toBe("");
  });
});
