/** Mirrors TimelineAssembleIn.transition_duration_seconds bounds (0.0 – 3.0) in openapi.json. */
export const MAX_TRANSITION_DURATION_SECONDS = 3;

export interface AssemblySettings {
  sequenceName: string;
  defaultTransition: string;
  transitionDuration: number;
  allowMissingShots: boolean;
  subtitleFormat: string;
  subtitleContent: string;
  bgmName: string;
  bgmVolume: number;
  includeBgm: boolean;
}

export const DEFAULT_ASSEMBLY_SETTINGS: AssemblySettings = {
  sequenceName: "Master Cut v1",
  defaultTransition: "hard_cut",
  transitionDuration: 0,
  allowMissingShots: true,
  subtitleFormat: "srt",
  subtitleContent: "",
  bgmName: "Main Score Track",
  bgmVolume: 0.8,
  includeBgm: false,
};
