import i18n from "@/lib/i18n";

/**
 * `shot_size` and `camera_motion` are free strings in the API contract (defaults `medium_shot`
 * and `static`), so only known values are translated; anything else is shown as the raw value.
 */
function normalise(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function label(group: "shotSize" | "cameraMotion", value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  const key = normalise(raw);
  const path = `shot-board:labels.${group}.${key}`;
  return key && i18n.exists(path) ? i18n.t(path as never) : raw.replace(/_/g, " ");
}

export function shotSizeLabel(value: string): string {
  return label("shotSize", value);
}

export function cameraMotionLabel(value: string): string {
  return label("cameraMotion", value);
}
