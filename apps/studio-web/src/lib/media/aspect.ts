import { createContext, useContext } from "react";

export interface MediaAspect {
  /** CSS `aspect-ratio` value, e.g. "9 / 16". */
  ratio: string;
  portrait: boolean;
}

export const DEFAULT_MEDIA_ASPECT: MediaAspect = { ratio: "16 / 9", portrait: false };

/**
 * Project output shape (`ProjectOut.aspect_ratio`, "W:H") as a CSS aspect ratio, so frame wells
 * match what the provider renders instead of letterboxing every shot into 16:9.
 */
export function parseMediaAspect(value: string | null | undefined): MediaAspect {
  const match = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(value ?? "");
  if (!match) return DEFAULT_MEDIA_ASPECT;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!(width > 0 && height > 0)) return DEFAULT_MEDIA_ASPECT;
  return { ratio: `${width} / ${height}`, portrait: height > width };
}

/** `"9 / 16"` (as produced by {@link parseMediaAspect}) as width divided by height. */
export function aspectRatioValue(ratio: string): number {
  const match = /^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(ratio);
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  return width > 0 && height > 0 ? width / height : 16 / 9;
}

/** Provided by pages that show project media (Shot, Edit, Deliver); outside them 16:9 applies. */
export const MediaAspectContext = createContext<MediaAspect>(DEFAULT_MEDIA_ASPECT);

export function useMediaAspect(): MediaAspect {
  return useContext(MediaAspectContext);
}
