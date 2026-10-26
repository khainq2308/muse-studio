import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RouteErrorPage } from "@/app/route-error-page";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    "data-testid": testId,
  }: {
    children: React.ReactNode;
    to: string;
    "data-testid"?: string;
  }) => (
    <a href={to} data-testid={testId}>
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
});

describe("RouteErrorPage", () => {
  it("shows a generic error and recovery link without exposing exception details", () => {
    render(
      <RouteErrorPage error={new Error("Canvas calculation failed: secret=internal-token")} />,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Đã xảy ra sự cố khi tải trang",
    );
    expect(
      screen.getByText("Đã xảy ra lỗi bất ngờ trong quá trình hiển thị giao diện."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Canvas calculation failed/)).not.toBeInTheDocument();
    expect(screen.queryByText(/internal-token/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("route-error-message")).toBeNull();

    const homeLink = screen.getByTestId("route-error-home");
    expect(homeLink).toHaveAttribute("href", "/");
    expect(homeLink).toHaveTextContent("Về trang Tổng quan");
    expect(screen.queryByTestId("route-error-retry")).toBeNull();
  });

  it("offers a retry button when reset callback is provided", async () => {
    const user = userEvent.setup();
    const reset = vi.fn();
    render(<RouteErrorPage error={new Error("Temporary timeout")} reset={reset} />);

    const retryButton = screen.getByTestId("route-error-retry");
    expect(retryButton).toHaveTextContent("Thử lại");

    await user.click(retryButton);
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("renders headingLevel 2 when rendered inside nested route containers", () => {
    render(<RouteErrorPage error="String error payload" headingLevel={2} />);

    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Đã xảy ra sự cố khi tải trang",
    );
    expect(screen.queryByText("String error payload")).not.toBeInTheDocument();
  });

  it("handles non-error objects gracefully without crashing", () => {
    render(<RouteErrorPage error={{ unexpected: true }} />);

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.queryByTestId("route-error-message")).toBeNull();
  });

  it("offers a page reload instead of a retry when a code-split chunk failed to load", async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...original, reload },
    });
    try {
      render(
        <RouteErrorPage
          error={new TypeError("Failed to fetch dynamically imported module: /assets/x.js")}
          reset={vi.fn()}
        />,
      );
      expect(screen.queryByTestId("route-error-retry")).toBeNull();
      expect(screen.queryByText(/dynamically imported/)).not.toBeInTheDocument();
      const button = screen.getByTestId("route-error-reload");
      expect(button).toHaveTextContent("Tải lại trang");
      await user.click(button);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });

  it("does not offer a reload for ordinary errors", () => {
    render(<RouteErrorPage error={new Error("Temporary timeout")} reset={vi.fn()} />);
    expect(screen.queryByTestId("route-error-reload")).toBeNull();
  });
});
