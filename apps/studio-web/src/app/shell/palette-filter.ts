/**
 * Command palette matching. cmdk 1.x scores with a plain fuzzy match and has no diacritics
 * folding, so "canh" would not find "Cảnh" nor "kich ban" "Kịch bản". Both sides are folded
 * (NFD, combining marks removed, đ -> d, lower case) before scoring.
 */
export function foldText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Score in [0, 1]; 0 hides the item. Labels in `value` outrank `keywords` (ids, aliases), which
 * only match with a low weight so typing part of a UUID never floats a shot above a real label.
 */
export function paletteFilter(value: string, search: string, keywords?: readonly string[]): number {
  const query = foldText(search);
  if (!query) return 1;
  const label = foldText(value);
  const extra = (keywords ?? []).map(foldText).filter(Boolean);

  if (label === query) return 1;
  if (label.startsWith(query)) return 0.9;
  if (label.split(" ").some((word) => word.startsWith(query))) return 0.8;
  if (label.includes(query)) return 0.6;

  const tokens = query.split(" ");
  if (tokens.every((token) => label.includes(token))) return 0.5;
  if (extra.some((keyword) => keyword.includes(query))) return 0.2;
  const pool = [label, ...extra].join(" ");
  if (tokens.every((token) => pool.includes(token))) return 0.1;
  return 0;
}
