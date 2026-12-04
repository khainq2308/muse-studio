import type { ProjectShot } from "@/entities/shot/api";
import { navigatorOrder } from "@/entities/shot/order";

type PosterShot = Pick<
  ProjectShot,
  | "id"
  | "scene_id"
  | "sequence_index"
  | "selected_take_id"
  | "last_frame_asset_id"
  | "first_frame_asset_id"
>;

/** In-browser limit for a project poster (a full PNG frame), as for Shot stage frames. */
export const POSTER_MAX_BYTES = 20 * 1024 * 1024;

/**
 * The frame that stands for a project, in Shot stage order: the last frame of the first shot with
 * a selected take, or else the first shot's generated first frame (a storyboard before any take).
 * There is no poster endpoint; this is an existing frame asset.
 */
export function posterFrame(shots: readonly PosterShot[]): string | null {
  const ordered = navigatorOrder(shots);
  return (
    ordered.find((shot) => shot.selected_take_id && shot.last_frame_asset_id)
      ?.last_frame_asset_id ??
    ordered.find((shot) => shot.first_frame_asset_id)?.first_frame_asset_id ??
    null
  );
}
