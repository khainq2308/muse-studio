/**
 * Sort comparator for API timestamps, newest first. Compares the parsed instant rather than the
 * string: the API emits timezone-aware UTC (`…Z`) and omits a zero fraction, so lexical order
 * can disagree with time order. Unparseable values sort last.
 */
export function compareNewestFirst(a: string, b: string): number {
  const left = Date.parse(a);
  const right = Date.parse(b);
  const leftValid = Number.isFinite(left);
  const rightValid = Number.isFinite(right);
  if (leftValid && rightValid) return right - left;
  if (leftValid) return -1;
  if (rightValid) return 1;
  return 0;
}
