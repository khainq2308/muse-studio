import { describe, expect, it } from "vitest";
import { defaultScriptStudioView, parseScriptStudioView } from "@/features/script-studio/search";

describe("parseScriptStudioView", () => {
  it("keeps known views and drops anything else", () => {
    expect(parseScriptStudioView("script")).toBe("script");
    expect(parseScriptStudioView("import")).toBe("import");
    expect(parseScriptStudioView("Import")).toBeUndefined();
    expect(parseScriptStudioView(1)).toBeUndefined();
    expect(parseScriptStudioView(undefined)).toBeUndefined();
  });

  it("drops the retired Story Bible view, which is now always beside the script", () => {
    expect(parseScriptStudioView("bible")).toBeUndefined();
  });
});

describe("defaultScriptStudioView", () => {
  const none = { hasEntries: false, hasShots: false, bibleFailed: false };

  it("starts an empty project at the import desk", () => {
    expect(defaultScriptStudioView(none)).toBe("import");
  });

  it("opens the script once the project has entries or shots", () => {
    expect(defaultScriptStudioView({ ...none, hasEntries: true })).toBe("script");
    expect(defaultScriptStudioView({ ...none, hasShots: true })).toBe("script");
  });

  it("opens the script when the Story Bible failed to load, so the error is visible", () => {
    expect(defaultScriptStudioView({ ...none, bibleFailed: true })).toBe("script");
  });
});
