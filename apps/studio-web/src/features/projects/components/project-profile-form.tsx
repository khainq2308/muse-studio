import { LoaderCircle, Save, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useUpdateProject, type Project, type ProjectUpdateRequest } from "@/entities/project/api";
import {
  PROJECT_ASPECT_RATIO_OPTIONS,
  PROJECT_FPS_OPTIONS,
  PROJECT_LANGUAGE_OPTIONS,
  PROJECT_STYLE_PRESET_OPTIONS,
} from "@/entities/project/options";
import { actionErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";

const fieldClass =
  "h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

/** The stored value first if it is not one of the suggestions, so saving never drops it. */
function withCurrent<T extends string | number>(options: readonly T[], current: T): T[] {
  return options.includes(current) ? [...options] : [current, ...options];
}

interface ProjectProfileFormProps {
  project: Project;
  onDone: () => void;
}

/**
 * Edit a project's profile (`PATCH /api/v1/projects/{id}`): only changed fields are sent.
 * Takes and frames already rendered keep their shape; the new aspect ratio, frame rate and
 * style apply to what is generated and exported next, which the form says before saving.
 */
export function ProjectProfileForm({ project, onDone }: ProjectProfileFormProps) {
  const { t } = useTranslation("projects");
  const id = useId();
  const adminToken = useSessionStore((state) => state.adminToken);
  const update = useUpdateProject(project.id);
  const [values, setValues] = useState({
    name: project.name,
    description: project.description,
    aspect_ratio: project.aspect_ratio,
    fps: project.fps,
    style_preset: project.style_preset,
    language: project.language,
  });
  const set = <K extends keyof typeof values>(key: K, value: (typeof values)[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  const changes: ProjectUpdateRequest = {};
  if (values.name.trim() !== project.name) changes.name = values.name.trim();
  if (values.description.trim() !== project.description)
    changes.description = values.description.trim();
  for (const key of ["aspect_ratio", "fps", "style_preset", "language"] as const) {
    if (values[key] !== project[key]) Object.assign(changes, { [key]: values[key] });
  }
  const changed = Object.keys(changes).length > 0;
  const shapeChanged =
    changes.aspect_ratio !== undefined ||
    changes.fps !== undefined ||
    changes.style_preset !== undefined;
  const blankName = values.name.trim().length === 0;

  return (
    <form
      data-testid="project-profile-form"
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed || blankName) return;
        update.mutate(changes, { onSuccess: onDone });
      }}
    >
      <label className="space-y-1 text-xs font-medium" htmlFor={`${id}-name`}>
        <span>{t("form.name")}</span>
        <input
          id={`${id}-name`}
          className={fieldClass}
          value={values.name}
          maxLength={255}
          disabled={update.isPending}
          aria-invalid={blankName || undefined}
          onChange={(event) => set("name", event.target.value)}
        />
      </label>
      <label className="space-y-1 text-xs font-medium sm:col-span-1 lg:col-span-2">
        <span>{t("form.description")}</span>
        <input
          className={fieldClass}
          value={values.description}
          maxLength={2000}
          disabled={update.isPending}
          onChange={(event) => set("description", event.target.value)}
        />
      </label>
      <label className="space-y-1 text-xs font-medium">
        <span>{t("form.aspectRatio")}</span>
        <select
          className={fieldClass}
          value={values.aspect_ratio}
          disabled={update.isPending}
          onChange={(event) => set("aspect_ratio", event.target.value)}
        >
          {withCurrent<string>(PROJECT_ASPECT_RATIO_OPTIONS, project.aspect_ratio).map((ratio) => (
            <option key={ratio} value={ratio}>
              {ratio}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1 text-xs font-medium">
        <span>{t("form.frameRate")}</span>
        <select
          className={fieldClass}
          value={values.fps}
          disabled={update.isPending}
          onChange={(event) => set("fps", Number(event.target.value))}
        >
          {withCurrent<number>(PROJECT_FPS_OPTIONS, project.fps).map((value) => (
            <option key={value} value={value}>
              {t("form.fpsUnit", { value })}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1 text-xs font-medium">
        <span>{t("form.language")}</span>
        <select
          className={fieldClass}
          value={values.language}
          disabled={update.isPending}
          onChange={(event) => set("language", event.target.value)}
        >
          {withCurrent<string>(PROJECT_LANGUAGE_OPTIONS, project.language).map((language) => (
            <option key={language} value={language}>
              {language}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1 text-xs font-medium sm:col-span-2 lg:col-span-3">
        <span>{t("form.stylePreset")}</span>
        <select
          className={fieldClass}
          value={values.style_preset}
          disabled={update.isPending}
          onChange={(event) => set("style_preset", event.target.value)}
        >
          {withCurrent<string>(PROJECT_STYLE_PRESET_OPTIONS, project.style_preset).map((preset) => (
            <option key={preset} value={preset}>
              {preset}
            </option>
          ))}
        </select>
      </label>

      {shapeChanged && (
        <p
          role="note"
          className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 p-2.5 text-xs text-warning sm:col-span-2 lg:col-span-3"
        >
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {t("settings.profile.shapeChangeNote")}
        </p>
      )}
      {update.isError && (
        <p role="alert" className="text-xs text-destructive sm:col-span-2 lg:col-span-3">
          {actionErrorMessage(update.error, adminToken, t("actions.updateProject"))}
        </p>
      )}
      <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-3">
        <Button type="submit" size="sm" disabled={!changed || blankName || update.isPending}>
          {update.isPending ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Save aria-hidden="true" />
          )}
          {t("settings.profile.save")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={update.isPending}
          onClick={onDone}
        >
          {t("settings.profile.cancel")}
        </Button>
      </div>
    </form>
  );
}
