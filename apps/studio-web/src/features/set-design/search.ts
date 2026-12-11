/**
 * Set design stage URL state: `?set=<location code>` is the location shown and `?cam=<camera id>`
 * the selected camera, so both deep-link and survive a reload. Without `set` the first location
 * of the Story Bible is shown.
 */
export interface SetDesignSearch {
  set?: string;
  cam?: string;
}

export function parseSetSearch(value: unknown): string | undefined {
  // The router's default parser JSON-decodes values, so a numeric-looking code arrives as a number.
  const code = typeof value === "number" ? String(value) : value;
  return typeof code === "string" && /^[\w-]{1,128}$/.test(code) ? code : undefined;
}

export function parseCameraSearch(value: unknown): string | undefined {
  return typeof value === "string" && /^cam_[0-9a-f]{8}$/.test(value) ? value : undefined;
}
