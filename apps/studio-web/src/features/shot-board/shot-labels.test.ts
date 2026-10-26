import { describe, expect, it } from "vitest";
import { cameraMotionLabel, shotSizeLabel } from "@/features/shot-board/shot-labels";

describe("shot labels", () => {
  it("translates known values, tolerating case, spaces and hyphens", () => {
    expect(shotSizeLabel("medium_shot")).toBe("Trung cảnh");
    expect(shotSizeLabel("Close-Up")).toBe("Cận cảnh");
    expect(cameraMotionLabel("static")).toBe("Cố định");
    expect(cameraMotionLabel("Dolly In")).toBe("Dolly tiến");
  });

  it("falls back to the raw value for unknown or odd values", () => {
    expect(shotSizeLabel("bird_eye_view")).toBe("bird eye view");
    expect(cameraMotionLabel("a.b:c")).toBe("a.b:c");
    expect(shotSizeLabel("")).toBe("");
    expect(shotSizeLabel("   ")).toBe("");
  });
});
