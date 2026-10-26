import type { ResolvedTheme, ThemePreference } from "@/lib/theme/storage";

const LIGHT_QUERY = "(prefers-color-scheme: light)";

/**
 * Fallback browser chrome colour per theme. The live value is read from the `--background` token
 * in styles/globals.css (the single source); these constants only apply where computed styles are
 * unavailable. The CSP forbids inline scripts, so the static `<meta name="theme-color">` in
 * index.html cannot read the token before the bundle runs.
 */
const THEME_COLOR_FALLBACK: Record<ResolvedTheme, string> = { dark: "#07080a", light: "#e9ebee" };

function themeColor(theme: ResolvedTheme): string {
  const live = getComputedStyle(document.documentElement).getPropertyValue("--background").trim();
  return live || THEME_COLOR_FALLBACK[theme];
}

export function systemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "dark";
  return window.matchMedia(LIGHT_QUERY).matches ? "light" : "dark";
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  return preference === "system" ? systemTheme() : preference;
}

/** Point the token set in styles/globals.css at the resolved theme. */
export function applyTheme(theme: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColor(theme));
}

/** Notify when the OS appearance changes; returns an unsubscribe function. */
export function onSystemThemeChange(listener: (theme: ResolvedTheme) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(LIGHT_QUERY);
  const handler = () => listener(media.matches ? "light" : "dark");
  media.addEventListener("change", handler);
  return () => media.removeEventListener("change", handler);
}
