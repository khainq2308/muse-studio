import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Vitest runs from the app root; CSS imports are stubbed, so read the token file directly.
const css = readFileSync(path.resolve(process.cwd(), "src/styles/globals.css"), "utf8");

/** Hex tokens of the block that starts at `selector`. */
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]),
  );
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_TOKENS = [
  "foreground",
  "muted-foreground",
  "success",
  "warning",
  "info",
  "destructive",
  "selection",
];

describe.each([
  ["dark", ":root,"],
  ["light", ':root[data-theme="light"]'],
])("%s theme tokens", (_, selector) => {
  const theme = tokens(selector);

  it.each(TEXT_TOKENS)("%s text meets WCAG AA (4.5:1) on background and card", (token) => {
    expect(theme[token]).toBeDefined();
    expect(contrast(theme[token], theme.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme[token], theme.card)).toBeGreaterThanOrEqual(4.5);
  });

  it("primary buttons keep their label readable", () => {
    expect(contrast(theme["primary-foreground"], theme.primary)).toBeGreaterThanOrEqual(4.5);
  });
});
