import { MessageCircleQuestion, RotateCcw, Send } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

interface ProviderQuestionReplyProps {
  /** What the image model answered instead of an image (rendered as plain text). */
  text: string;
  options: readonly string[];
  busy: boolean;
  /** Retry with the operator's choice or note added to the prompt (spends one image). */
  onAnswer: (note: string) => void;
  /** Retry with the same prompt (spends one image). */
  onRetry: () => void;
}

/**
 * The image model declined and asked instead of rendering. The task was already cancelled (the
 * account is free for the next image); the operator picks an option, writes a short direction,
 * or retries as is. Each choice renders a new image.
 */
export function ProviderQuestionReply({
  text,
  options,
  busy,
  onAnswer,
  onRetry,
}: ProviderQuestionReplyProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const [note, setNote] = useState("");
  return (
    <div
      className="space-y-2 rounded-lg border border-warning/30 bg-warning/5 p-2.5 text-xs"
      data-testid="provider-question"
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
              onClick={() => onAnswer(option)}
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
          if (note.trim()) onAnswer(note.trim());
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          {t("imageGeneration.noteLabel")}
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
          {t("imageGeneration.sendNote")}
        </Button>
      </form>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-7 px-2"
        disabled={busy}
        onClick={onRetry}
      >
        <RotateCcw className="size-3.5" aria-hidden="true" />
        {t("imageGeneration.retryAsIs")}
      </Button>
    </div>
  );
}
