import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AspectStage } from "@/components/shared/aspect-stage";
import { aspectRatioValue, parseMediaAspect } from "@/lib/media/aspect";

afterEach(cleanup);

describe("AspectStage", () => {
  it.each([
    ["9:16", 9 / 16],
    ["1:1", 1],
    ["16:9", 16 / 9],
    ["21:9", 21 / 9],
  ])("sizes a %s frame from its box with the ratio and no fixed height", (aspect, value) => {
    const { ratio } = parseMediaAspect(aspect);
    expect(aspectRatioValue(ratio)).toBeCloseTo(value);
    render(
      <AspectStage ratio={ratio} className="h-40 w-80">
        <span>frame</span>
      </AspectStage>,
    );
    const frame = screen.getByTestId("aspect-stage-frame");
    expect(frame.style.aspectRatio.replace(/\s/g, "")).toBe(ratio.replace(/\s/g, ""));
    expect(frame.style.width).toContain("cqw");
    expect(frame.style.width).toContain("cqh");
    expect(frame.style.height).toBe("");
    expect(screen.getByTestId("aspect-stage").className).toContain("container-type:size");
    cleanup();
  });

  it("falls back to 16:9 for an unreadable ratio", () => {
    expect(aspectRatioValue("nonsense")).toBeCloseTo(16 / 9);
  });
});
