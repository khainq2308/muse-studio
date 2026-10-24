import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThemeSwitcher } from "@/components/shared/theme-switcher";
import { useThemeStore } from "@/lib/stores/theme-store";
import { THEME_STORAGE_KEY, clearStoredThemePreference } from "@/lib/theme/storage";

describe("ThemeSwitcher", () => {
  beforeEach(() => {
    useThemeStore.setState({ preference: "dark", resolved: "dark" });
  });

  afterEach(() => {
    clearStoredThemePreference();
    delete document.documentElement.dataset.theme;
  });

  it("names the current theme and switches to the chosen one", async () => {
    const user = userEvent.setup();
    render(<ThemeSwitcher />);

    const trigger = screen.getByTestId("theme-switcher");
    expect(trigger).toHaveAccessibleName("Giao diện hiện tại: Tối");

    await user.click(trigger);
    await user.click(await screen.findByRole("menuitemradio", { name: "Sáng" }));

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(screen.getByTestId("theme-switcher")).toHaveAccessibleName("Giao diện hiện tại: Sáng");
  });
});
