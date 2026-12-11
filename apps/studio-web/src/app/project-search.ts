import { parseCharacterDnaSearch } from "@/features/character-dna/search";
import { parseCameraSearch, parseSetSearch } from "@/features/set-design/search";
import { parseScriptStudioView, type ScriptStudioView } from "@/features/script-studio/search";
import { validateShotBoardSearch, type ShotBoardSearch } from "@/features/shot-board/search";
import { parseWorkflowRunSearch } from "@/features/workflow-canvas/search";

/** Optional per-module URL state of `/projects/$projectId/$module`. */
export interface ProjectModuleSearch extends ShotBoardSearch {
  /** Script & Story Bible view (`?view=script|bible`). */
  view?: ScriptStudioView;
  /** Workflow run shown on the canvas (`?run=<run_id>`). */
  run?: string;
  /** Character shown on the Character DNA stage (`?character=<code_name>`). */
  character?: string;
  /** Location shown on the set design stage (`?set=<code_name>`). */
  set?: string;
  /** Camera selected on the set design stage (`?cam=<camera id>`). */
  cam?: string;
}

/**
 * Route `validateSearch`: each module's keys are validated by that module. Every key is always
 * returned (possibly `undefined`) because the router merges the result over the raw search.
 */
export function validateProjectModuleSearch(search: Record<string, unknown>): ProjectModuleSearch {
  return {
    ...validateShotBoardSearch(search),
    view: parseScriptStudioView(search.view),
    run: parseWorkflowRunSearch(search.run),
    character: parseCharacterDnaSearch(search.character),
    set: parseSetSearch(search.set),
    cam: parseCameraSearch(search.cam),
  };
}
