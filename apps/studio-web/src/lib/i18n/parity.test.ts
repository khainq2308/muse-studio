import { describe, expect, it } from "vitest";
import { resources } from "./index";

function getNormalizedKeyPaths(obj: Record<string, unknown>, prefix = ""): Set<string> {
  const keys = new Set<string>();

  for (const [key, value] of Object.entries(obj)) {
    // Strip plural suffix (_one, _other, etc.) to get base semantic key
    const baseKey = key.replace(/_(one|other|zero|two|few|many)$/, "");
    const fullPath = prefix ? `${prefix}.${baseKey}` : baseKey;

    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const nested = getNormalizedKeyPaths(value as Record<string, unknown>, fullPath);
      for (const k of nested) keys.add(k);
    } else {
      keys.add(fullPath);
    }
  }

  return keys;
}

/** Every `{{placeholder}}` and `<tag>` of each leaf string, keyed by its normalized path. */
function getTokens(obj: Record<string, unknown>, prefix = ""): Map<string, Set<string>> {
  const tokens = new Map<string, Set<string>>();
  for (const [key, value] of Object.entries(obj)) {
    const baseKey = key.replace(/_(one|other|zero|two|few|many)$/, "");
    const fullPath = prefix ? `${prefix}.${baseKey}` : baseKey;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [path, found] of getTokens(value as Record<string, unknown>, fullPath)) {
        tokens.set(path, new Set([...(tokens.get(path) ?? []), ...found]));
      }
    } else if (typeof value === "string") {
      const found = new Set<string>();
      for (const match of value.matchAll(/\{\{\s*([\w.]+)\s*(?:,[^}]*)?\}\}/g)) {
        found.add(`{{${match[1]}}}`);
      }
      for (const match of value.matchAll(/<\/?([a-zA-Z][\w-]*)\s*\/?>/g)) {
        found.add(`<${match[1]}>`);
      }
      tokens.set(fullPath, new Set([...(tokens.get(fullPath) ?? []), ...found]));
    }
  }
  return tokens;
}

describe("i18n key parity between vi and en", () => {
  const viNamespaces = resources.vi;
  const enNamespaces = resources.en;

  const allNamespaces = Object.keys(viNamespaces) as (keyof typeof viNamespaces)[];

  it("has identical namespaces in vi and en", () => {
    expect(Object.keys(viNamespaces).sort()).toEqual(Object.keys(enNamespaces).sort());
  });

  allNamespaces.forEach((ns) => {
    it(`has 100% normalized key parity in namespace: ${ns}`, () => {
      const viKeys = getNormalizedKeyPaths(viNamespaces[ns] as Record<string, unknown>);
      const enKeys = getNormalizedKeyPaths(enNamespaces[ns] as Record<string, unknown>);

      const missingInEn = [...viKeys].filter((k) => !enKeys.has(k));
      const missingInVi = [...enKeys].filter((k) => !viKeys.has(k));

      expect(missingInEn, `Keys missing in en/${ns}.json`).toEqual([]);
      expect(missingInVi, `Keys missing in vi/${ns}.json`).toEqual([]);
    });
  });

  allNamespaces.forEach((ns) => {
    it(`uses the same {{placeholders}} and <tags> in vi and en for namespace: ${ns}`, () => {
      const vi = getTokens(viNamespaces[ns] as Record<string, unknown>);
      const en = getTokens(enNamespaces[ns] as Record<string, unknown>);
      const mismatches: string[] = [];
      for (const [path, viSet] of vi) {
        const enSet = en.get(path);
        if (!enSet) continue; // a missing key is reported by the key parity test
        // Plural forms may legitimately drop {{count}} in a language without plural nouns.
        const ignore = new Set(["{{count}}"]);
        const a = [...viSet].filter((token) => !ignore.has(token)).sort();
        const b = [...enSet].filter((token) => !ignore.has(token)).sort();
        if (a.join("|") !== b.join("|")) {
          mismatches.push(`${path}: vi [${a.join(", ")}] vs en [${b.join(", ")}]`);
        }
      }
      expect(mismatches, `Placeholder mismatch in ${ns}`).toEqual([]);
    });
  });
});
