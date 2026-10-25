import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ModuleLoadingFallback from "@/app/module-loading-fallback";

describe("ModuleLoadingFallback", () => {
  it("renders loading indicator with accessible status role", () => {
    render(<ModuleLoadingFallback />);

    const statusEl = screen.getByRole("status");
    expect(statusEl).toBeInTheDocument();
    expect(screen.getByTestId("module-loading-fallback")).toBeInTheDocument();
  });
});
