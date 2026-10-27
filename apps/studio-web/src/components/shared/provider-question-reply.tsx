import { MessageCircleQuestion, RotateCcw, Send, SkipForward } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useAnswerReferenceImageJob } from "@/entities/reference-image/api";
import type { ImageAnswer, ReferenceImageJob } from "@/entities/reference-image/state";
import { actionErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";

interface ProviderQuestionReplyProps {
  /** What the image model answered instead of an image (rendered as plain text). */
  text: string;
  options: readonly string[];
  busy: boolean;
  /**
   * `live`: the model's conversation is still open and the answer goes into it (no new image).
   * Otherwise it was closed and each action starts a new image with the answer in the prompt.
   */
  live?: boolean;
  /** The operator picked an option or wrote a direction. */
  onAnswer: (answer: ImageAnswer) => void;
  /** Live: skip this image. Closed: retry with the same prompt (spends one image). */
  onSecondary: () => void;
  error?: string | null;
}

/**
 * The image model declined and asked instead of rendering. Never answered automatically: the
 * operator picks an option, writes a short direction, or skips / retries as is.
 */
export function ProviderQuestionReply({
  text,
  options,
  busy,
  live = false,
  onAnswer,
  onSecondary,
  error,
}: ProviderQuestionReplyProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const [note, setNote] = useState("");
  return (
    <div
      className="space-y-2 rounded-lg border border-warning/30 bg-warning/5 p-2.5 text-xs"
      data-testid="provider-question"
      data-live={live || undefined}
    >
      <p className="flex items-start gap-1.5 text-foreground">
        <MessageCircleQuestion
          className="mt-0.5 size-3.5 shrink-0 text-warning"
          aria-hidden="true"
        />
        <span className="min-w-0 break-words">{text}</span>
      </p>
      {options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant="outline"
              className="h-auto rounded-full px-2.5 py-1 text-left text-xs whitespace-normal"
              disabled={busy}
              onClick={() => onAnswer({ choice: option })}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
      <form
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (note.trim()) onAnswer({ text: note.trim() });
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          {live ? t("imageGeneration.replyLabel") : t("imageGeneration.noteLabel")}
        </label>
        <input
          id={inputId}
          value={note}
          maxLength={500}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t("imageGeneration.notePlaceholder")}
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        />
        <Button type="submit" size="sm" className="h-8" disabled={busy || !note.trim()}>
          <Send className="size-3.5" aria-hidden="true" />
          {live ? t("imageGeneration.sendReply") : t("imageGeneration.sendNote")}
        </Button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2"
          disabled={busy}
          onClick={onSecondary}
        >
          {live ? (
            <SkipForward className="size-3.5" aria-hidden="true" />
          ) : (
            <RotateCcw className="size-3.5" aria-hidden="true" />
          )}
          {live ? t("imageGeneration.skip") : t("imageGeneration.retryAsIs")}
        </Button>
        <span className="text-muted-foreground">
          {live ? t("imageGeneration.liveHint") : t("imageGeneration.closedHint")}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The question of a job that is still `awaiting_input`: the answer (or skip) goes to the
 * model's open conversation, so it keeps the context of its own question.
 */
export function LiveQuestionReply({
  projectId,
  job,
}: {
  projectId: string;
  job: ReferenceImageJob;
}) {
  const { t } = useTranslation();
  const adminToken = useSessionStore((state) => state.adminToken);
  const answer = useAnswerReferenceImageJob(projectId);
  if (!job.question) return null;
  return (
    <ProviderQuestionReply
      live
      text={job.question.text}
      options={job.question.options}
      busy={answer.isPending}
      onAnswer={(value) => answer.mutate({ jobId: job.id, answer: value })}
      onSecondary={() => answer.mutate({ jobId: job.id, answer: "skip" })}
      error={
        answer.isError
          ? actionErrorMessage(answer.error, adminToken, t("imageGeneration.replyAction"))
          : null
      }
    />
  );
}
