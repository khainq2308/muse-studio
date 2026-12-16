import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Vitest runs from the app root; CSS imports are stubbed, so read the token file directly.
const css = readFileSync(path.resolve(process.cwd(), "src/styles/globals.css"), "utf8");

type Rgb = [number, number, number];

function parseHex(value: string): Rgb {
  return [1, 3, 5].map((offset) => parseInt(value.slice(offset, offset + 2), 16)) as Rgb;
}

/** `rgb(r g b)` or `rgb(r g b / a)`; alpha is returned separately. */
function parseRgbFunction(value: string): { rgb: Rgb; alpha: number } | null {
  const match = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*(?:\/\s*([\d.]+)\s*)?\)$/.exec(value);
  if (!match) return null;
  return {
    rgb: [Number(match[1]), Number(match[2]), Number(match[3])],
    alpha: match[4] === undefined ? 1 : Number(match[4]),
  };
}

/** Raw `--token: value;` pairs of the block that starts at `selector`. */
function rawTokens(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  expect(start, `${selector} block exists`).toBeGreaterThanOrEqual(0);
  const block = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  );
}

/**
 * Tokens with a transparent alpha (borders, glass, hatch, scrim) are decorative or composited
 * over arbitrary content, so a fixed text-contrast ratio is not defined for them. They are
 * listed here explicitly so a new translucent token is never skipped silently: the parser test
 * below fails for any colour token that is neither opaque nor in this list.
 */
const TRANSLUCENT_TOKENS = new Set([
  "border",
  "input",
  "glass",
  "glass-strong",
  "glass-border",
  "overlay-scrim",
]);

/** Opaque colour tokens (hex or rgb()) of a theme, as RGB triples. */
function colours(selector: string): Record<string, Rgb> {
  const result: Record<string, Rgb> = {};
  for (const [name, value] of Object.entries(rawTokens(selector))) {
    if (value.startsWith("#")) {
      result[name] = parseHex(value);
      continue;
    }
    const fn = parseRgbFunction(value);
    if (fn && fn.alpha === 1) result[name] = fn.rgb;
  }
  return result;
}

function luminance([r, g, b]: Rgb): number {
  const channel = (raw: number) => {
    const value = raw / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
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
  "rec",
];

const STATUS_TOKENS = ["success", "warning", "info", "destructive", "selection", "rec"];

/** Foreground/background pairs that are rendered together by the UI. */
const PAIRS: ReadonlyArray<[string, string]> = [
  ["primary-foreground", "primary"],
  ["destructive-foreground", "destructive"],
  ["selection-foreground", "selection"],
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["popover-foreground", "popover"],
  ["card-foreground", "card"],
  ["muted-foreground", "secondary"],
  ["muted-foreground", "accent"],
  ["muted-foreground", "popover"],
  ["muted-foreground", "muted"],
  ...STATUS_TOKENS.map((token): [string, string] => [token, "accent"]),
  ...STATUS_TOKENS.map((token): [string, string] => [token, "popover"]),
];

describe.each([
  ["dark", ":root,"],
  ["light", ':root[data-theme="light"]'],
])("%s theme tokens", (_, selector) => {
  const theme = colours(selector);

  it("parses rgb() and hex tokens and leaves no colour token silently unchecked", () => {
    const raw = rawTokens(selector);
    for (const [name, value] of Object.entries(raw)) {
      const isColour = value.startsWith("#") || value.startsWith("rgb(");
      if (!isColour) continue;
      if (value.startsWith("rgb("))
        expect(parseRgbFunction(value), `${name} parses`).not.toBeNull();
      expect(
        name in theme || TRANSLUCENT_TOKENS.has(name),
        `--${name} is neither opaque nor listed as translucent`,
      ).toBe(true);
    }
  });

  it.each(TEXT_TOKENS)("%s text meets WCAG AA (4.5:1) on background and card", (token) => {
    expect(theme[token]).toBeDefined();
    expect(contrast(theme[token], theme.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme[token], theme.card)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(PAIRS)("%s on %s meets WCAG AA (4.5:1)", (foreground, background) => {
    expect(theme[foreground], `--${foreground}`).toBeDefined();
    expect(theme[background], `--${background}`).toBeDefined();
    expect(contrast(theme[foreground], theme[background])).toBeGreaterThanOrEqual(4.5);
  });

  it("focus ring is a 3:1 non-text contrast against the page and the card", () => {
    expect(contrast(theme.ring, theme.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(theme.ring, theme.card)).toBeGreaterThanOrEqual(3);
  });
});

describe("shared utilities required by other agents exist", () => {
  it.each(["focus-ring", "focus-ring-within", "shot-selected", "hatch", "cv-auto", "shimmer"])(
    "defines @utility %s",
    (name) => {
      expect(css).toContain(`@utility ${name} {`);
    },
  );
});
