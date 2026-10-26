import i18n from "i18next";

export function getIntlLocale(language?: string): string {
  const current = language || i18n.language || "vi";
  return current === "en" ? "en-US" : "vi-VN";
}

function parseDateInput(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "number") {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

/**
 * Format a date via Intl.DateTimeFormat according to active locale.
 */
export function formatDate(
  value: Date | string | number | null | undefined,
  options?: Intl.DateTimeFormatOptions,
  language?: string,
): string {
  const date = parseDateInput(value);
  if (!date) return "";
  const locale = getIntlLocale(language);
  return new Intl.DateTimeFormat(locale, options ?? { dateStyle: "medium" }).format(date);
}

/**
 * Format a time via Intl.DateTimeFormat according to active locale.
 */
export function formatTime(
  value: Date | string | number | null | undefined,
  options?: Intl.DateTimeFormatOptions,
  language?: string,
): string {
  const date = parseDateInput(value);
  if (!date) return "";
  const locale = getIntlLocale(language);
  return new Intl.DateTimeFormat(locale, options ?? { timeStyle: "medium" }).format(date);
}

/**
 * Format a date and time via Intl.DateTimeFormat according to active locale.
 */
export function formatDateTime(
  value: Date | string | number | null | undefined,
  options?: Intl.DateTimeFormatOptions,
  language?: string,
): string {
  const date = parseDateInput(value);
  if (!date) return "";
  const locale = getIntlLocale(language);
  return new Intl.DateTimeFormat(
    locale,
    options ?? { dateStyle: "medium", timeStyle: "medium" },
  ).format(date);
}

/**
 * Format a number via Intl.NumberFormat according to active locale.
 */
export function formatNumber(
  value: number | null | undefined,
  options?: Intl.NumberFormatOptions,
  language?: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  const locale = getIntlLocale(language);
  return new Intl.NumberFormat(locale, options).format(value);
}

/**
 * Seconds for display with the locale's decimal separator and a unit, e.g. "1,5 s" in
 * Vietnamese and "1.5 s" in English. At most two decimals by default, no trailing zeros.
 * The one shared helper for durations in the UI: use it instead of `toFixed` or template
 * strings, which print a "." in every language.
 */
export function formatSeconds(
  value: number | null | undefined,
  options: { maximumFractionDigits?: number; minimumFractionDigits?: number } = {},
  language?: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  const formatted = formatNumber(value, { maximumFractionDigits: 2, ...options }, language);
  return `${formatted} s`;
}

const RELATIVE_UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/**
 * Format how long ago (or until) a moment is, e.g. "8 phút trước", in the largest whole unit.
 * Anything under a minute reads as "now". The phrase starts lowercase so it reads mid-sentence
 * ("Cập nhật hôm qua"); Intl capitalises some Vietnamese phrases.
 */
export function formatRelativeTime(
  value: Date | string | number | null | undefined,
  now: number = Date.now(),
  language?: string,
): string {
  const date = parseDateInput(value);
  if (!date) return "";
  const seconds = Math.round((date.getTime() - now) / 1000);
  const format = new Intl.RelativeTimeFormat(getIntlLocale(language), { numeric: "auto" });
  const match = RELATIVE_UNITS.find(([, size]) => Math.abs(seconds) >= size);
  const phrase = match
    ? format.format(Math.trunc(seconds / match[1]), match[0])
    : format.format(0, "second");
  return phrase.charAt(0).toLocaleLowerCase(getIntlLocale(language)) + phrase.slice(1);
}
