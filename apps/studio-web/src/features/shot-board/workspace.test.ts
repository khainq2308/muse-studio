import { afterEach, describe, expect, it } from "vitest";
import { shotApprovalLabel, shotLabel } from "@/features/shot-board/state";
import { takeActionErrorMessage } from "@/features/shot-board/takes";
import { makeShot } from "@/features/shot-board/test-fixtures";
import {
  fittedCardWidth,
  filterSceneGroups,
  formatSeconds,
  isShotBlocked,
  resolveSelectedShot,
  shotFilterCounts,
  shotFilterLabel,
  shotLintSummary,
  textOrMissing,
} from "@/features/shot-board/workspace";
import { ApiError } from "@/lib/api/client";
import { changeLanguage } from "@/lib/i18n";

const blocker = {
  code: "MISSING_REFERENCE",
  severity: "blocker" as const,
  message: "Reference image required.",
  field: "reference_asset_ids",
};
const warning = { code: "LONG", severity: "warning" as const, message: "Long.", field: null };

const shots = [
  makeShot({ id: "b", scene_id: "scene-2", sequence_index: 3 }),
  makeShot({ id: "a", sequence_index: 1, selected_take_id: "take-1", approval_state: "approved" }),
  makeShot({ id: "c", sequence_index: 2, generation_state: "blocked_upstream_frame" }),
  makeShot({ id: "d", scene_id: "scene-2", sequence_index: 4, lint_report: [blocker] }),
];

describe("shot workspace helpers", () => {
  it("never invents values for missing data", () => {
    expect(textOrMissing("")).toBe("—");
    expect(textOrMissing("  ")).toBe("—");
    expect(textOrMissing(null)).toBe("—");
    expect(textOrMissing("wide")).toBe("wide");
    expect(formatSeconds(Number.NaN)).toBe("—");
    expect(formatSeconds(0.1 + 0.2)).toBe("0,3 s");
  });

  it("derives blocked state from generation state and lint blockers", () => {
    expect(isShotBlocked(shots[2]!)).toBe(true);
    expect(isShotBlocked(shots[3]!)).toBe(true);
    expect(isShotBlocked(makeShot({ generation_state: "blocked_reference" }))).toBe(true);
    expect(isShotBlocked(makeShot({ lint_report: [warning] }))).toBe(false);
  });

  it("counts and filters shots by real fields, keeping scene and sequence order", () => {
    expect(shotFilterCounts(shots)).toEqual({ all: 4, needs_take: 3, blocked: 2, approved: 1 });
    expect(
      filterSceneGroups(shots, "all").map((group) => [
        group.sceneId,
        group.shots.map((shot) => shot.id),
      ]),
    ).toEqual([
      ["scene-1", ["a", "c"]],
      ["scene-2", ["b", "d"]],
    ]);
    expect(
      filterSceneGroups(shots, "blocked").map((group) => group.shots.map((shot) => shot.id)),
    ).toEqual([["c"], ["d"]]);
    expect(filterSceneGroups(shots, "approved")).toHaveLength(1);
  });

  it("resolves the URL shot, falling back to the first shot in navigator order", () => {
    expect(resolveSelectedShot(shots, "d")?.id).toBe("d");
    expect(resolveSelectedShot(shots, undefined)?.id).toBe("a");
    expect(resolveSelectedShot(shots, "missing")?.id).toBe("a");
    expect(resolveSelectedShot([], "a")).toBeUndefined();
  });

  it("summarises lint with blockers before warnings", () => {
    expect(shotLintSummary({ lint_report: [warning, blocker] }).label).toBe("1 lỗi chặn");
    expect(shotLintSummary({ lint_report: [warning, warning] }).label).toBe("2 cảnh báo");
    expect(shotLintSummary({ lint_report: [] }).label).toBe("Không có lỗi lint");
  });
});

describe("shot board helpers in English", () => {
  afterEach(async () => {
    await changeLanguage("vi");
  });

  it("follows the UI language, with English plurals and translated action names", async () => {
    await changeLanguage("en");
    expect(shotLintSummary({ lint_report: [warning] }).label).toBe("1 lint warning");
    expect(shotLintSummary({ lint_report: [warning, warning] }).label).toBe("2 lint warnings");
    expect(shotApprovalLabel("needs_review")).toBe("Needs review");
    expect(shotFilterLabel("needs_take")).toBe("Needs take");
    expect(shotLabel({ sequence_index: 2, title: "Chase" })).toBe("Shot 2 · Chase");
    expect(takeActionErrorMessage(new ApiError({ status: 403, detail: "no" }), "flag")).toBe(
      "The current session does not have permission to save the continuity flag.",
    );
  });
});

describe("fittedCardWidth", () => {
  it("widens cards until the scenes fill their rows, within bounds", () => {
    // Two-shot scenes, two per row.
    expect(fittedCardWidth(1290, 240, [2, 2, 2, 2])).toBe(292);
    // One-shot scenes: two big cards fill a 900 px row as well as three small ones, and win.
    expect(fittedCardWidth(900, 240, [1, 1, 1, 1, 1, 1])).toBe(430);
    // Never wider than 2x the base.
    expect(fittedCardWidth(300, 140, [1])).toBe(280);
    expect(fittedCardWidth(0, 240, [2])).toBeNull();
  });

  it("fits mixed two- and three-shot scenes instead of assuming one scene length", () => {
    // The Conan v4 script at 1440 px (1376 px of content). Assuming two-shot scenes gave 314 px
    // cards, so every three-shot scene sat alone with a quarter of its row empty.
    const scenes = [2, 3, 3, 3, 2, 3, 2, 3, 3, 2, 3, 3, 2, 2, 2, 2, 4, 3, 2, 2, 2, 2];
    expect(fittedCardWidth(1376, 240, scenes)).toBe(432);
    // Three-shot scenes now fill a row exactly: 3 cards and 2 connectors.
    expect(3 * 432 + 2 * 40).toBe(1376);
  });

  it("never makes a card wider than the row on a narrow screen", () => {
    // A two-shot scene wraps to one card per row; the card and its connector still fit.
    expect(fittedCardWidth(500, 240, [2])).toBe(460);
    expect(fittedCardWidth(350, 240, [2, 3])).toBe(310);
  });
});
