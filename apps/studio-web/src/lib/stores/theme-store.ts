import { create } from "zustand";
import { applyTheme, onSystemThemeChange, resolveTheme } from "@/lib/theme";
import {
  getStoredThemePreference,
  setStoredThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from "@/lib/theme/storage";

interface ThemeState {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (preference: ThemePreference) => void;
}

const initialPreference = getStoredThemePreference();

export const useThemeStore = create<ThemeState>((set) => ({
  preference: initialPreference,
  resolved: resolveTheme(initialPreference),
  setPreference: (preference) => {
    setStoredThemePreference(preference);
    const resolved = resolveTheme(preference);
    applyTheme(resolved);
    set({ preference, resolved });
  },
}));

/**
 * Apply the stored theme before the first render and follow OS changes while the
 * preference is "system". Returns an unsubscribe function for tests.
 */
export function initTheme(): () => void {
  applyTheme(useThemeStore.getState().resolved);
  return onSystemThemeChange((theme) => {
    if (useThemeStore.getState().preference !== "system") return;
    applyTheme(theme);
    useThemeStore.setState({ resolved: theme });
  });
}
