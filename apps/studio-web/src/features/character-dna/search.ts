/**
 * Character DNA stage URL state: `?character=<code_name>` is the character shown, so a selected
 * character deep-links and survives a reload. Without it the first character of the cast is shown.
 */
export interface CharacterDnaSearch {
  character?: string;
}

export function parseCharacterDnaSearch(value: unknown): string | undefined {
  // The router's default parser JSON-decodes values, so a numeric-looking code arrives as a number.
  const code = typeof value === "number" ? String(value) : value;
  return typeof code === "string" && /^[\w-]{1,128}$/.test(code) ? code : undefined;
}
