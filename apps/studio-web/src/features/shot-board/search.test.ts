import { describe, expect, it } from "vitest";
import { validateShotBoardSearch } from "@/features/shot-board/search";

describe("validateShotBoardSearch", () => {
  it("keeps a shot ID, a known inspector tab and the board layout", () => {
    expect(validateShotBoardSearch({ shot: "shot-2", tab: "continuity", layout: "board" })).toEqual(
      { shot: "shot-2", tab: "continuity", layout: "board" },
    );
  });

  it("drops unknown tabs and layouts, blank or non-string shots and unrelated keys", () => {
    // Keys are present but undefined so they override the raw values the router merges in.
    const dropped = validateShotBoardSearch({ shot: "  ", tab: "storyboard", layout: "grid" });
    expect(dropped).toStrictEqual({ shot: undefined, tab: undefined, layout: undefined });
    expect(validateShotBoardSearch({ shot: { id: "x" }, tab: 3 })).toEqual({});
  });

  it("falls back to the default tab for links from before Takes moved onto the stage", () => {
    expect(validateShotBoardSearch({ shot: "shot-1", tab: "takes" }).tab).toBeUndefined();
  });

  it("restores a numeric-looking shot ID that the router JSON-decoded", () => {
    expect(validateShotBoardSearch({ shot: 42 })).toEqual({
      shot: "42",
      tab: undefined,
      layout: undefined,
    });
  });
});
