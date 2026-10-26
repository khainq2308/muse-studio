import { sameTitleCard, type TitleCard } from "@/features/timeline-editor/title-card";

/** Mirrors TimelineAssembleIn.transition_duration_seconds bounds (0.0 – 3.0) in openapi.json. */
export const MAX_TRANSITION_DURATION_SECONDS = 3;

export interface AssemblySettings {
  sequenceName: string;
  defaultTransition: string;
  transitionDuration: number;
  allowMissingShots: boolean;
  subtitleFormat: string;
  subtitleContent: string;
  /** Title card text typed in the Sequence tab; null follows the saved sequence's title card. */
  titleText: string | null;
  /** Title card seconds typed in the Sequence tab; null follows the saved sequence. */
  titleDurationSeconds: number | null;
}

export const DEFAULT_ASSEMBLY_SETTINGS: AssemblySettings = {
  sequenceName: "Master Cut v1",
  defaultTransition: "hard_cut",
  transitionDuration: 0,
  allowMissingShots: true,
  subtitleFormat: "srt",
  subtitleContent: "",
  titleText: null,
  titleDurationSeconds: null,
};

/** The title card the settings describe: typed values, else the saved sequence's card. */
export function effectiveTitleCard(settings: AssemblySettings, saved: TitleCard): TitleCard {
  return {
    text: settings.titleText ?? saved.text,
    durationSeconds: settings.titleDurationSeconds ?? saved.durationSeconds,
  };
}

/** Equal settings, comparing title cards by what they describe rather than how they were set. */
export function sameAssemblySettings(
  a: AssemblySettings,
  b: AssemblySettings,
  savedTitle: TitleCard,
): boolean {
  const keys = (Object.keys(a) as Array<keyof AssemblySettings>).filter(
    (key) => key !== "titleText" && key !== "titleDurationSeconds",
  );
  return (
    keys.every((key) => a[key] === b[key]) &&
    sameTitleCard(effectiveTitleCard(a, savedTitle), effectiveTitleCard(b, savedTitle))
  );
}
