import { create } from "zustand";
import type { TimelineSequence } from "@/features/timeline-editor/api";
import {
  defaultResolutionFor,
  isExportAspectRatio,
  type ExportAspectRatio,
} from "@/features/timeline-editor/export-options";

export const EXPORT_FPS_OPTIONS = [24, 25, 30] as const;

/** ExportLaunchIn.fps bounds. */
function isExportFps(fps: number): boolean {
  return Number.isInteger(fps) && fps >= 12 && fps <= 60;
}

/**
 * Frame rates offered in Deliver: the presets plus the timeline's own rate (for example 60), so a
 * sequence is never silently exported at a different rate than it was assembled at.
 */
export function exportFpsOptions(timeline: TimelineSequence | undefined): number[] {
  const options: number[] = [...EXPORT_FPS_OPTIONS];
  if (timeline && isExportFps(timeline.fps) && !options.includes(timeline.fps)) {
    options.push(timeline.fps);
  }
  return options.sort((a, b) => a - b);
}

export interface ExportSession {
  aspectRatio: ExportAspectRatio;
  resolution: string;
  fps: number;
  /** The export launched from Deliver, so its status survives switching stages. */
  activeExportId: string | null;
  /** Sequence the active export rendered; a later saved version makes that export outdated. */
  exportSequenceId: string | null;
}

/** Until the user picks a format, export in the sequence's own shape and frame rate. */
export function defaultExportSession(timeline: TimelineSequence | undefined): ExportSession {
  const aspectRatio: ExportAspectRatio =
    timeline && isExportAspectRatio(timeline.aspect_ratio) ? timeline.aspect_ratio : "16:9";
  const fps = timeline && isExportFps(timeline.fps) ? timeline.fps : 24;
  return {
    aspectRatio,
    resolution: defaultResolutionFor(aspectRatio),
    fps,
    activeExportId: null,
    exportSequenceId: null,
  };
}

interface ExportSessionState {
  /** Per-project choice, kept in memory only: it survives switching stages, not reloads. */
  byProject: Record<string, ExportSession>;
  set: (projectId: string, session: ExportSession) => void;
}

export const useExportSessionStore = create<ExportSessionState>((set) => ({
  byProject: {},
  set: (projectId, session) =>
    set((state) => ({ byProject: { ...state.byProject, [projectId]: session } })),
}));
