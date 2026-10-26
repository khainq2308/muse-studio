import { useEffect } from "react";

/** Open the palette with ⌘K / Ctrl+K from anywhere in the app. */
export function useCommandPaletteShortcut(onToggle: () => void) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      // Leave the shortcut to anything that already handled it (an editor, another dialog).
      if (event.defaultPrevented) return;
      // Ignore keys that belong to an input method editor (Vietnamese Telex/VNI, CJK).
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onToggle();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onToggle]);
}
