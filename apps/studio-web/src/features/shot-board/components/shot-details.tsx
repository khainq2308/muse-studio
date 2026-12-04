import { Link2, PencilLine } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { EntityChip } from "@/features/shot-board/components/entity-chip";
import { ShotLintReport } from "@/features/shot-board/components/shot-lint-report";
import { cameraMotionLabel, shotSizeLabel } from "@/features/shot-board/shot-labels";
import {
  shotApprovalLabel,
  shotContinuityLabel,
  shotGenerationLabel,
  shotLabel,
  type ProjectShot,
} from "@/features/shot-board/state";
import {
  MISSING,
  formatSeconds,
  shotLintSummary,
  textOrMissing,
} from "@/features/shot-board/workspace";
import { cn } from "@/lib/utils";

function Field({
  label,
  children,
  wide = false,
  testId,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
  testId?: string;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border border-border bg-background px-3 py-2",
        wide && "sm:col-span-2 xl:col-span-3",
      )}
    >
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd
        data-testid={testId}
        className="mt-0.5 whitespace-pre-wrap break-words text-sm text-foreground"
      >
        {children}
      </dd>
    </div>
  );
}

function shotName(shotId: string | null, shots: readonly ProjectShot[]): ReactNode {
  if (!shotId) return MISSING;
  const shot = shots.find((candidate) => candidate.id === shotId);
  return (
    <span className="inline-flex items-center gap-1 break-all">
      <Link2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
      {shot ? shotLabel(shot) : shotId}
    </span>
  );
}

function assetId(value: string | null): ReactNode {
  return value ? <code className="break-all text-xs">{value}</code> : MISSING;
}

/** Read-only shot fields; missing values render as a dash, never as invented defaults. */
export function ShotDetails({
  shot,
  shots,
  entities,
}: {
  shot: ProjectShot;
  /** All shots of the project, to name the previous/next shot. */
  shots: readonly ProjectShot[];
  /** Story Bible entries by code, to show names instead of codes. */
  entities?: ReadonlyMap<string, StoryBibleEntity>;
}) {
  const { t } = useTranslation("shot-board");
  const locationCode = shot.location_code.trim();
  return (
    <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" data-testid="shot-details">
      <Field label={t("details.action")} wide>
        {/* The cast by name (as in the Prompt tab), not by Story Bible code. */}
        {shot.subject_codes.length > 0 && (
          <span className="mb-1.5 flex flex-wrap gap-1.5">
            {shot.subject_codes.map((code) => (
              <EntityChip key={code} code={code} entity={entities?.get(code)} kind="character" />
            ))}
          </span>
        )}
        {textOrMissing(shot.action)}
      </Field>
      <Field label={t("details.actionStart")} wide>
        {textOrMissing(shot.action_start)}
      </Field>
      <Field label={t("details.actionEnd")} wide>
        {textOrMissing(shot.action_end)}
      </Field>
      <Field label={t("details.location")}>
        {locationCode ? (
          <span title={locationCode}>
            {entities?.get(locationCode)?.display_name ?? locationCode}
          </span>
        ) : (
          MISSING
        )}
      </Field>
      <Field label={t("details.shotSize")}>
        {shot.shot_size ? shotSizeLabel(shot.shot_size) : MISSING}
      </Field>
      <Field label={t("details.cameraMotion")}>
        {shot.camera_motion ? cameraMotionLabel(shot.camera_motion) : MISSING}
      </Field>
      <Field label={t("details.duration")}>{formatSeconds(shot.duration_seconds)}</Field>
      <Field label={t("details.approval")}>{shotApprovalLabel(shot.approval_state)}</Field>
      <Field label={t("details.generation")}>{shotGenerationLabel(shot.generation_state)}</Field>
      <Field label={t("details.composition")} wide>
        {textOrMissing(shot.composition)}
      </Field>
      <Field label={t("details.dialogue")} wide testId="shot-dialogue">
        {textOrMissing(shot.dialogue)}
      </Field>
      <Field label={t("details.continuity")}>{shotContinuityLabel(shot.continuity_mode)}</Field>
      <Field label={t("details.previousShot")}>{shotName(shot.previous_shot_id, shots)}</Field>
      <Field label={t("details.nextShot")}>{shotName(shot.next_shot_id, shots)}</Field>
      <Field label={t("details.firstFrame")} testId="shot-first-frame">
        {assetId(shot.first_frame_asset_id)}
      </Field>
      <Field label={t("details.lastFrame")}>{assetId(shot.last_frame_asset_id)}</Field>
      <Field label={t("details.selectedTake")}>{assetId(shot.selected_take_id)}</Field>
      <Field label={t("details.referenceLock")}>
        {shot.requires_reference_lock ? t("details.required") : t("details.notRequired")}
      </Field>
      <Field label={t("details.referenceAssets")}>
        {shot.reference_asset_ids.length > 0 ? (
          <span className="flex flex-wrap gap-1">
            {shot.reference_asset_ids.map((id) => (
              <code key={id} className="break-all text-xs">
                {id}
              </code>
            ))}
          </span>
        ) : (
          MISSING
        )}
      </Field>
    </dl>
  );
}

/** Compiled prompt (read-only) and the Prompt Linter report of the stored shot. */
/** Small mono section heading of the inspector, as in the studio prototype. */
export function InspectorHeading({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <h4 className="mb-2 flex items-baseline justify-between gap-2 font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase">
      <span>{children}</span>
      {aside}
    </h4>
  );
}

function renderPromptWithEntityPills(text: string, codes: readonly string[]): ReactNode {
  const validCodes = codes.map((code) => code.trim()).filter(Boolean);
  if (validCodes.length === 0) return text;
  const escaped = validCodes.map((code) => code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(@?(?:${escaped.join("|")}))`, "gi");
  const parts = text.split(pattern);
  if (parts.length <= 1) return text;
  const lowerCodes = new Set(validCodes.map((code) => code.toLowerCase()));
  return parts.map((part, index) => {
    const bare = part.startsWith("@") ? part.slice(1) : part;
    if (lowerCodes.has(bare.toLowerCase())) {
      return (
        <span
          key={index}
          className="inline-flex items-center rounded-md border border-border bg-[var(--glass-strong)] px-1.5 py-0.5 font-mono text-xs text-selection"
        >
          {part}
        </span>
      );
    }
    return part;
  });
}

/**
 * What the next take is generated from, readable at a glance: the shot's cast, set and props as
 * named chips with their reference image, and its action. The compiled prompt sent to the
 * provider, the negative prompt and the hash fold away; lint issues are listed when there are any.
 */
export function ShotPromptLint({
  shot,
  entities,
  onEditActionBoundaries,
}: {
  shot: ProjectShot;
  /** Story Bible entries by code, for display names and reference avatars. */
  entities?: ReadonlyMap<string, StoryBibleEntity>;
  /** Opens the shot editor on the action boundaries; read-only views omit it (no shortcut). */
  onEditActionBoundaries?: () => void;
}) {
  const { t } = useTranslation("shot-board");
  const label = shotLabel(shot);
  const lint = shotLintSummary(shot);
  const handoffUnspecified = shot.lint_report.some(
    (issue) => issue.code === "ACTION_HANDOFF_UNSPECIFIED",
  );
  const subjectCodes = shot.subject_codes.map((code) => code.trim()).filter(Boolean);
  const locationCode = shot.location_code.trim();
  const propCodes = (shot.prop_codes ?? []).map((code) => code.trim()).filter(Boolean);
  const hasEntities = subjectCodes.length > 0 || Boolean(locationCode) || propCodes.length > 0;
  const promptText = shot.prompt_final.trim();
  const action = shot.action.trim();

  return (
    <div className="space-y-4">
      <section>
        <InspectorHeading
          aside={
            <span
              data-testid="shot-prompt-lint-state"
              className={cn(
                "font-sans text-xs tracking-normal normal-case",
                lint.level === "clear"
                  ? "text-success"
                  : lint.level === "warning"
                    ? "text-warning"
                    : "text-destructive",
              )}
            >
              {lint.level === "clear" ? "✓ " : ""}
              {lint.label}
            </span>
          }
        >
          {t("studio.prompt")}
        </InspectorHeading>
        {hasEntities && (
          <div className="mb-3 flex flex-wrap gap-1.5" data-testid="shot-prompt-entities">
            {subjectCodes.map((code) => (
              <EntityChip
                key={`s-${code}`}
                code={code}
                entity={entities?.get(code)}
                kind="character"
              />
            ))}
            {locationCode && (
              <EntityChip
                code={locationCode}
                entity={entities?.get(locationCode)}
                kind="location"
              />
            )}
            {propCodes.map((code) => (
              <EntityChip key={`p-${code}`} code={code} entity={entities?.get(code)} kind="prop" />
            ))}
          </div>
        )}
        <p data-testid="shot-action" className="text-sm leading-relaxed break-words">
          {action || MISSING}
        </p>
        <details className="group mt-3 rounded-xl border border-border px-3 py-2 text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground select-none">
            {t("details.sentPrompt", { count: promptText.length })}
          </summary>
          <p
            data-testid="shot-prompt-final"
            className="mt-2 text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground"
          >
            {promptText
              ? renderPromptWithEntityPills(promptText, [...subjectCodes, locationCode])
              : MISSING}
          </p>
          <p className="mt-3 text-xs font-medium">{t("details.negativePrompt")}</p>
          <p
            data-testid="shot-negative-prompt"
            className="mt-1 text-xs break-words whitespace-pre-wrap text-muted-foreground"
          >
            {textOrMissing(shot.negative_prompt)}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            {t("details.promptHash")}:{" "}
            <code className="break-all">{shot.prompt_hash ? shot.prompt_hash : MISSING}</code>
          </p>
        </details>
      </section>
      {shot.lint_report.length > 0 && (
        <section>
          <InspectorHeading>{t("details.promptLinter")}</InspectorHeading>
          <ShotLintReport issues={shot.lint_report} label={t("details.linterFor", { label })} />
          {handoffUnspecified && onEditActionBoundaries && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              aria-label={t("details.editActionBoundariesFor", { label })}
              onClick={onEditActionBoundaries}
            >
              <PencilLine aria-hidden="true" />
              {t("details.editActionBoundaries")}
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
