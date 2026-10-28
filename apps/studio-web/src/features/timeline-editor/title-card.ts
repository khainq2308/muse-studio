import type { TimelineAssembleRequest } from "@/features/timeline-editor/api";

/**
 * Title card of a sequence: text on black at the start of the export. Rules mirror
 * `normalize_title_card` (apps/orchestrator/muse_orchestrator/services/timeline_service.py), which
 * the assemble route, the export planner and the renderer share:
 * - `duration_seconds` is a finite number from 0 to 60; 0 (or absent) means no title card;
 * - a positive duration needs non-empty text (`title` wins over `text` when both are set);
 * - each text field is at most 2000 characters;
 * - the duration is rounded to milliseconds, so a positive value must round to at least 0.001 s.
 */

export const MAX_TITLE_CARD_SECONDS = 60;
export const MAX_TITLE_CARD_TEXT_CHARS = 2000;

type TitleCardPayload = NonNullable<TimelineAssembleRequest["title_card"]>;

export interface TitleCard {
  text: string;
  durationSeconds: number;
}

export const NO_TITLE_CARD: TitleCard = { text: "", durationSeconds: 0 };

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** The title card stored on a sequence, read leniently (legacy rows may lack a duration). */
export function savedTitleCard(
  raw: Readonly<Record<string, unknown>> | null | undefined,
): TitleCard {
  if (!raw) return NO_TITLE_CARD;
  const title = typeof raw.title === "string" ? raw.title : "";
  const text = typeof raw.text === "string" ? raw.text : "";
  const duration = typeof raw.duration_seconds === "number" ? raw.duration_seconds : 0;
  return {
    text: title.trim() ? title : text,
    durationSeconds: Number.isFinite(duration) && duration > 0 ? round3(duration) : 0,
  };
}

/** Seconds the title card adds at the start of the sequence (0 when it would not render). */
export function titleCardDuration(card: TitleCard): number {
  return validateTitleCard(card).valid && card.text.trim() ? card.durationSeconds : 0;
}

export function sameTitleCard(a: TitleCard, b: TitleCard): boolean {
  return a.text === b.text && a.durationSeconds === b.durationSeconds;
}

export type TitleCardErrorKey =
  | "titleDurationNumber"
  | "titleDurationRange"
  | "titleDurationTooSmall"
  | "titleTextRequired"
  | "titleTextTooLong";

export interface TitleCardErrors {
  valid: boolean;
  duration?: TitleCardErrorKey;
  text?: TitleCardErrorKey;
}

export function validateTitleCard(card: TitleCard): TitleCardErrors {
  const errors: TitleCardErrors = { valid: true };
  const duration = card.durationSeconds;
  if (typeof duration !== "number" || !Number.isFinite(duration)) {
    errors.duration = "titleDurationNumber";
  } else if (duration < 0 || duration > MAX_TITLE_CARD_SECONDS) {
    errors.duration = "titleDurationRange";
  } else if (duration > 0 && round3(duration) === 0) {
    errors.duration = "titleDurationTooSmall";
  }
  if (card.text.length > MAX_TITLE_CARD_TEXT_CHARS) {
    errors.text = "titleTextTooLong";
  } else if (!errors.duration && duration > 0 && !card.text.trim()) {
    errors.text = "titleTextRequired";
  }
  errors.valid = !errors.duration && !errors.text;
  return errors;
}

/**
 * `title_card` for an assemble request. An unchanged card is sent back verbatim (other keys
 * included). A changed card replaces `title` with `text`, because the backend prefers `title`.
 */
export function titleCardPayload(
  raw: Readonly<Record<string, unknown>> | null | undefined,
  card: TitleCard,
): TitleCardPayload {
  const saved = savedTitleCard(raw);
  if (sameTitleCard(saved, card)) return { ...(raw ?? {}) };
  if (!card.text.trim() && card.durationSeconds === 0) return {};
  const rest: Record<string, unknown> = { ...(raw ?? {}) };
  delete rest.title;
  return { ...rest, text: card.text, duration_seconds: round3(card.durationSeconds) };
}
