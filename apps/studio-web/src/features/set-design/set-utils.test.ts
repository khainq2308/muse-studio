import { describe, expect, it } from "vitest";
import {
  facingTowardCentre,
  nextSetStep,
  roundPlan,
  setReadiness,
  sideOf,
  turn,
  viewState,
  wallsDraft,
  wallsEqual,
  wallsRequest,
} from "@/features/set-design/set-utils";

describe("compass helpers", () => {
  it("snaps bearings to the eight sides and turns in 45° steps", () => {
    expect(sideOf(0)).toBe("north");
    expect(sideOf(44)).toBe("north_east");
    expect(sideOf(-90)).toBe("west");
    expect(sideOf(359)).toBe("north");
    expect(turn("north", 1)).toBe("north_east");
    expect(turn("north", -1)).toBe("north_west");
    expect(turn("south_west", 4)).toBe("north_east");
  });

  it("points a camera dropped by a wall into the room (north at the top of the plan)", () => {
    expect(facingTowardCentre(0.5, 0.95)).toBe("north");
    expect(facingTowardCentre(0.5, 0.05)).toBe("south");
    expect(facingTowardCentre(0.05, 0.5)).toBe("east");
    expect(facingTowardCentre(0.95, 0.5)).toBe("west");
    expect(facingTowardCentre(0.05, 0.95)).toBe("north_east");
    expect(facingTowardCentre(0.5, 0.5)).toBe("north");
  });

  it("keeps plan positions inside the plan at three decimals", () => {
    expect(roundPlan(0.12345)).toBe(0.123);
    expect(roundPlan(-0.2)).toBe(0);
    expect(roundPlan(1.4)).toBe(1);
  });
});

describe("set readiness", () => {
  it("reads the set from the Story Bible entry and names the next step", () => {
    const empty = setReadiness({ mutable_attributes: { lighting_rule: "x" } });
    expect(empty).toEqual({ walls: 0, hasPlan: false, cameras: 0, approvedViews: 0 });
    expect(nextSetStep(empty)).toBe("walls");

    const partly = setReadiness({
      mutable_attributes: {
        set: {
          walls: { north: "window", east: " " },
          floor_plan_asset_id: "ast_plan",
          cameras: [
            { view_asset_id: "ast_v1", view_approved: true },
            { view_asset_id: "ast_v2", view_approved: false },
          ],
        },
      },
    });
    expect(partly).toEqual({ walls: 1, hasPlan: true, cameras: 2, approvedViews: 1 });
    expect(nextSetStep(partly)).toBe("views");
    expect(nextSetStep({ ...partly, approvedViews: 2 })).toBe("ready");
    expect(nextSetStep({ ...partly, hasPlan: false })).toBe("plan");
    expect(nextSetStep({ ...partly, cameras: 0 })).toBe("cameras");
  });

  it("names a camera's view state", () => {
    expect(viewState({ view_asset_id: null, view_approved: false })).toBe("missing");
    expect(viewState({ view_asset_id: "ast", view_approved: false })).toBe("pending");
    expect(viewState({ view_asset_id: "ast", view_approved: true })).toBe("approved");
  });
});

describe("walls draft", () => {
  it("holds every side and sends only the sides with text", () => {
    const draft = wallsDraft({ north: "window", south: "door" });
    expect(Object.keys(draft)).toHaveLength(8);
    expect(draft.east).toBe("");
    const edited = { ...draft, east: "  pictures  ", north: "   " };
    expect(wallsRequest(edited)).toEqual({ walls: { east: "pictures", south: "door" } });
    expect(wallsEqual(draft, { ...draft, north: "window " })).toBe(true);
    expect(wallsEqual(draft, edited)).toBe(false);
  });
});
