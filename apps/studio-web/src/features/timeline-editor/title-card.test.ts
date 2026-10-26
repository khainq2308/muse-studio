import { describe, expect, it } from "vitest";
import {
  savedTitleCard,
  titleCardDuration,
  titleCardPayload,
  validateTitleCard,
} from "@/features/timeline-editor/title-card";

describe("savedTitleCard", () => {
  it("reads text and duration, preferring a non-empty `title` like the backend", () => {
    expect(savedTitleCard({ text: "Hello", duration_seconds: 2 })).toEqual({
      text: "Hello",
      durationSeconds: 2,
    });
    expect(savedTitleCard({ title: "A", text: "B", duration_seconds: 1 }).text).toBe("A");
    expect(savedTitleCard({ title: "  ", text: "B" }).text).toBe("B");
    expect(savedTitleCard({})).toEqual({ text: "", durationSeconds: 0 });
    expect(savedTitleCard(undefined)).toEqual({ text: "", durationSeconds: 0 });
    expect(savedTitleCard({ text: "x", duration_seconds: "3" }).durationSeconds).toBe(0);
  });
});

describe("validateTitleCard (normalize_title_card bounds)", () => {
  it("accepts 0 – 60 s and requires text for a positive duration", () => {
    expect(validateTitleCard({ text: "", durationSeconds: 0 }).valid).toBe(true);
    expect(validateTitleCard({ text: "Hi", durationSeconds: 60 }).valid).toBe(true);
    expect(validateTitleCard({ text: "Hi", durationSeconds: 60.01 }).duration).toBe(
      "titleDurationRange",
    );
    expect(validateTitleCard({ text: "Hi", durationSeconds: -1 }).duration).toBe(
      "titleDurationRange",
    );
    expect(validateTitleCard({ text: "Hi", durationSeconds: Number.NaN }).duration).toBe(
      "titleDurationNumber",
    );
    expect(validateTitleCard({ text: "Hi", durationSeconds: 0.0004 }).duration).toBe(
      "titleDurationTooSmall",
    );
    expect(validateTitleCard({ text: "   ", durationSeconds: 2 }).text).toBe("titleTextRequired");
    expect(validateTitleCard({ text: "x".repeat(2001), durationSeconds: 0 }).text).toBe(
      "titleTextTooLong",
    );
  });

  it("only counts a valid, non-empty card towards the sequence length", () => {
    expect(titleCardDuration({ text: "Hi", durationSeconds: 2 })).toBe(2);
    expect(titleCardDuration({ text: "", durationSeconds: 2 })).toBe(0);
    expect(titleCardDuration({ text: "Hi", durationSeconds: 61 })).toBe(0);
  });
});

describe("titleCardPayload", () => {
  it("sends an unchanged card back verbatim", () => {
    const raw = { title: "Old", duration_seconds: 2, style: "plain" };
    expect(titleCardPayload(raw, { text: "Old", durationSeconds: 2 })).toEqual(raw);
    expect(titleCardPayload({}, { text: "", durationSeconds: 0 })).toEqual({});
  });

  it("replaces `title` with the edited text and keeps other keys", () => {
    expect(
      titleCardPayload(
        { title: "Old", duration_seconds: 2, style: "plain" },
        { text: "New", durationSeconds: 1.23456 },
      ),
    ).toEqual({ text: "New", duration_seconds: 1.235, style: "plain" });
  });

  it("clears the card when the text and duration are emptied", () => {
    expect(
      titleCardPayload({ text: "Old", duration_seconds: 2 }, { text: "", durationSeconds: 0 }),
    ).toEqual({});
  });
});
