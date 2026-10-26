import { describe, expect, it } from "vitest";
import { compareNewestFirst } from "@/lib/time";

describe("compareNewestFirst", () => {
  it("orders API timestamps by instant, not by string", () => {
    // The API emits UTC with a `Z` and drops a zero fraction, so string order is not time order:
    // "…:00Z" sorts after "…:00.5Z" as text although it is earlier.
    const items = [
      { id: "older", updated_at: "2026-10-26T11:00:00Z" },
      { id: "newest", updated_at: "2026-10-26T11:00:01Z" },
      { id: "newer", updated_at: "2026-10-26T11:00:00.500000Z" },
    ];
    const sorted = [...items].sort((a, b) => compareNewestFirst(a.updated_at, b.updated_at));
    expect(sorted.map((item) => item.id)).toEqual(["newest", "newer", "older"]);
  });

  it("compares equal offsets of the same instant as equal and puts unparseable values last", () => {
    expect(compareNewestFirst("2026-10-26T11:00:00Z", "2026-10-26T18:00:00+07:00")).toBe(0);
    const sorted = ["not-a-date", "2026-10-26T11:00:00Z"].sort(compareNewestFirst);
    expect(sorted).toEqual(["2026-10-26T11:00:00Z", "not-a-date"]);
  });
});
