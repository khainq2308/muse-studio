import { create } from "zustand";

/**
 * Lengths of audio files measured in this browser session, by asset id. The asset API carries no
 * duration, so a length is only known after the file was read locally: when it was just uploaded
 * from this browser (`measureLocalAudioDuration`) or once the preview loaded it on Play. The
 * music lane uses it to mark where a short track loops. Memory only; asset files never change.
 */
interface AudioDurationState {
  byAssetId: Record<string, number>;
  set: (assetId: string, seconds: number) => void;
}

export const useAudioDurationStore = create<AudioDurationState>((set) => ({
  byAssetId: {},
  set: (assetId, seconds) => {
    if (!assetId || !Number.isFinite(seconds) || seconds <= 0) return;
    set((state) =>
      state.byAssetId[assetId] === seconds
        ? state
        : { byAssetId: { ...state.byAssetId, [assetId]: seconds } },
    );
  },
}));

const MEASURE_TIMEOUT_MS = 5_000;

/**
 * Reads the duration of a file picked in this browser from its metadata (no network, nothing
 * uploaded twice). Resolves null when the browser cannot tell within a few seconds.
 */
export function measureLocalAudioDuration(file: Blob): Promise<number | null> {
  if (typeof URL.createObjectURL !== "function" || typeof document === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = document.createElement("audio");
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(value !== null && Number.isFinite(value) && value > 0 ? value : null);
    };
    const timer = setTimeout(() => finish(null), MEASURE_TIMEOUT_MS);
    audio.preload = "metadata";
    audio.onloadedmetadata = () => finish(audio.duration);
    audio.onerror = () => finish(null);
    audio.src = url;
  });
}
