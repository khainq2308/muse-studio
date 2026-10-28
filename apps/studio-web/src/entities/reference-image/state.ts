import type { components } from "@/lib/api/schema";

export type ReferenceImageJob = components["schemas"]["ReferenceImageJobOut"];
export type BibleReferenceRequest = components["schemas"]["BibleReferenceGenerateIn"];
export type FirstFrameRequest = components["schemas"]["ReferenceImageGenerateIn"];

/** The gateway's image model; the operator can type another one. */
export const DEFAULT_IMAGE_MODEL = "muse-image";
/** Story Bible entry types the backend can render a reference image for. */
export const REFERENCE_IMAGE_ENTRY_TYPES: readonly string[] = ["character", "location", "prop"];
/** A job polls the provider every 5 s for up to 15 minutes, dispatch retries included. */
export const REFERENCE_IMAGE_POLL_MS = 3000;
export const REFERENCE_IMAGE_POLL_WINDOW_MS = 30 * 60 * 1000;

export type ImageAnswer = { text: string } | { choice: string };

/**
 * The image model asked a question and keeps its conversation open: the operator's answer goes
 * to that same conversation (`POST .../reply`), not to a new image.
 */
export function isReferenceImageJobWaiting(job: ReferenceImageJob | undefined): boolean {
  return Boolean(job && job.state === "awaiting_input" && job.question && !job.stale);
}

/**
 * The image model asked a first question; the job dropped it and sent the request again in a
 * new conversation (no answer needed yet). Shown so the question does not vanish silently.
 */
export function isReferenceImageJobRetrying(job: ReferenceImageJob | undefined): boolean {
  return Boolean(
    job && (job.state === "running" || job.state === "queued") && job.question && !job.stale,
  );
}

/** Succeeded, failed, or silent long enough that the worker is gone (`stale`). */
export function isReferenceImageJobFinished(job: ReferenceImageJob | undefined): boolean {
  return Boolean(job && (job.state === "succeeded" || job.state === "failed" || job.stale));
}

/**
 * The prompt of a new job after the image model's conversation was closed (failed or skipped): the same prompt with
 * the operator's choice or direction appended, so the model gets the answer up front.
 */
export function withDirectorNote(prompt: string, note: string): string {
  return `${prompt.trim()}\n\nDirector's direction for this image (answering the image model's earlier question): ${note.trim()}`;
}
