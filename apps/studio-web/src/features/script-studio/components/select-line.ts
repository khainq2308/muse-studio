import { lineRange } from "@/features/script-studio/state";

/** Focus a textarea, select one 1-based line of its value and scroll it into view. */
export function selectTextareaLine(textarea: HTMLTextAreaElement | null, line: number): void {
  if (!textarea) return;
  const range = lineRange(textarea.value, line);
  if (!range) return;
  textarea.focus();
  textarea.setSelectionRange(range.start, range.end);
  const lineHeight = Number.parseFloat(getComputedStyle(textarea).lineHeight) || 18;
  textarea.scrollTop = Math.max(0, (line - 3) * lineHeight);
}
