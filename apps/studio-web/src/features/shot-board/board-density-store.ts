import { create } from "zustand";

/** `large`: cards with beats and every chip; `compact`: smaller cards, frame, title, camera, status. */
export type BoardDensity = "large" | "compact";

interface BoardDensityState {
  /** UI choice kept in memory, so it survives switching modules, not reloads. */
  density: BoardDensity;
  setDensity: (density: BoardDensity) => void;
}

export const useBoardDensityStore = create<BoardDensityState>((set) => ({
  density: "large",
  setDensity: (density) => set({ density }),
}));
