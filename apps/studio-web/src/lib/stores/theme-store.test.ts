import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initTheme, useThemeStore } from "@/lib/stores/theme-store";
import { applyTheme, resolveTheme } from "@/lib/theme";
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_STORAGE_KEY,
  clearStoredThemePreference,
  getStoredThemePreference,
} from "@/lib/theme/storage";

type Listener = () => void;

function mockSystemTheme(initial: "light" | "dark") {
  const listeners = new Set<Listener>();
  const media = {
    matches: initial === "light",
    addEventListener: (_: string, listener: Listener) => listeners.add(listener),
    removeEventListener: (_: string, listener: Listener) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", () => media);
  return {
    change(theme: "light" | "dark") {
      media.matches = theme === "light";
      listeners.forEach((listener) => listener());
    },
  };
}

describe("theme preference", () => {
  beforeEach(() => {
    clearStoredThemePreference();
    useThemeStore.setState({ preference: "dark", resolved: "dark" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearStoredThemePreference();
    delete document.documentElement.dataset.theme;
  });

  it("defaults to dark when nothing is stored, ignoring the OS setting", () => {
    mockSystemTheme("light");
    expect(DEFAULT_THEME_PREFERENCE).toBe("dark");
    expect(getStoredThemePreference()).toBe("dark");
  });

  it("ignores unknown stored values", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "sepia");
    expect(getStoredThemePreference()).toBe("dark");
  });

  it("persists the choice and applies it to the document", () => {
    useThemeStore.getState().setPreference("light");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(useThemeStore.getState().resolved).toBe("light");
  });

  it("resolves the system preference from the OS appearance", () => {
    mockSystemTheme("light");
    expect(resolveTheme("system")).toBe("light");
    applyTheme(resolveTheme("system"));
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("follows OS changes only while the preference is system", () => {
    const system = mockSystemTheme("dark");
    const stop = initTheme();
    useThemeStore.getState().setPreference("system");
    expect(document.documentElement.dataset.theme).toBe("dark");

    system.change("light");
    expect(document.documentElement.dataset.theme).toBe("light");

    useThemeStore.getState().setPreference("dark");
    system.change("light");
    expect(document.documentElement.dataset.theme).toBe("dark");
    stop();
  });
});
