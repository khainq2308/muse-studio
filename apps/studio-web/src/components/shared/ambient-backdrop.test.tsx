import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AmbientBackdrop } from "@/components/shared/ambient-backdrop";

describe("AmbientBackdrop", () => {
  it("renders nothing without a frame to sample", () => {
    const { container } = render(<AmbientBackdrop src={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the frame as a hidden decorative layer", () => {
    render(<AmbientBackdrop src="blob:frame" />);
    const layer = screen.getByTestId("ambient-backdrop");
    expect(layer).toHaveAttribute("aria-hidden", "true");
    expect(layer.querySelector("img")).toHaveAttribute("src", "blob:frame");
    expect(layer.querySelector("img")).toHaveAttribute("alt", "");
  });
});
