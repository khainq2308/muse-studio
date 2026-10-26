import { describe, expect, it } from "vitest";
import { foldText, paletteFilter } from "@/app/shell/palette-filter";

describe("foldText", () => {
  it("strips Vietnamese diacritics, maps đ and lower-cases", () => {
    expect(foldText("Cảnh")).toBe("canh");
    expect(foldText("Kịch bản")).toBe("kich ban");
    expect(foldText("Đường ĐI")).toBe("duong di");
  });

  it("treats composed and decomposed forms alike", () => {
    expect(foldText("Cảnh")).toBe(foldText("Cảnh"));
  });
});

describe("paletteFilter", () => {
  it("matches without diacritics in either direction", () => {
    expect(paletteFilter("Cảnh 1", "canh")).toBeGreaterThan(0);
    expect(paletteFilter("Kịch bản", "kich ban")).toBeGreaterThan(0);
    expect(paletteFilter("Canh 1", "cảnh")).toBeGreaterThan(0);
    expect(paletteFilter("Đường phố", "duong")).toBeGreaterThan(0);
  });

  it("returns 1 for an empty search and 0 for no match", () => {
    expect(paletteFilter("Anything", "")).toBe(1);
    expect(paletteFilter("Kịch bản", "zzz")).toBe(0);
  });

  it("ranks label matches above keyword (id) matches", () => {
    const label = paletteFilter("Shot 3", "shot 3", ["shot", "3f2a-uuid"]);
    const idOnly = paletteFilter("Dome opens", "3f2a", ["shot", "3f2a-uuid"]);
    expect(idOnly).toBeGreaterThan(0);
    expect(idOnly).toBeLessThan(0.5);
    expect(label).toBeGreaterThan(idOnly);
  });

  it("ranks prefixes above inner matches", () => {
    expect(paletteFilter("Dựng", "dun")).toBeGreaterThan(paletteFilter("Chỉnh dựng", "ung"));
  });
});
