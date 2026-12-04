import {
  AlertTriangle,
  CheckCircle2,
  Columns2,
  Image as ImageIcon,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
  XCircle,
} from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import {
  type CharacterDnaOut,
  type DnaFacePanel,
  type DnaReference,
  type DnaSheetKind,
  useApproveReference,
  useClassifyReference,
  useConfirmReferenceConflict,
  useRejectReference,
} from "@/features/character-dna/api";
import { DnaActionError } from "@/features/character-dna/components/dna-action-error";
import { DnaAssetImage } from "@/features/character-dna/components/dna-asset-image";
import { extractDnaProfile, FACE_PANELS } from "@/features/character-dna/dna-utils";
import { cn } from "@/lib/utils";

interface ReviewCompareViewProps {
  projectId: string;
  character: StoryBibleEntity;
  dna?: CharacterDnaOut;
  initialAssetId?: string;
  className?: string;
}

type CompareMode = "sideBySide" | "wipe";

/** One advisory finding of the sheet check (`services/sheet_check.py` `parse_comparison`). */
interface SheetDisagreement {
  path: string;
  expected: string;
  seen: string;
  against: string;
  why: string;
}

function readDisagreements(check: DnaReference["check"]): SheetDisagreement[] {
  const raw = check?.disagreements;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const d = item as Record<string, unknown>;
    const text = (key: string) => (typeof d[key] === "string" ? (d[key] as string) : "");
    return text("path")
      ? [
          {
            path: text("path"),
            expected: text("expected"),
            seen: text("seen"),
            against: text("against"),
            why: text("why"),
          },
        ]
      : [];
  });
}

const STATUS_TONE: Record<DnaReference["status"], string> = {
  approved: "border-success/40 bg-success/10 text-success",
  candidate: "border-warning/40 bg-warning/10 text-warning",
  needs_revalidation: "border-warning/40 bg-warning/10 text-warning",
  rejected: "border-destructive/40 bg-destructive/10 text-destructive",
};
const STATUS_DOT: Record<DnaReference["status"], string> = {
  approved: "bg-success",
  candidate: "bg-warning",
  needs_revalidation: "bg-warning",
  rejected: "bg-destructive",
};

export function ReviewCompareView({
  projectId,
  character,
  dna,
  initialAssetId,
  className,
}: ReviewCompareViewProps) {
  const { t } = useTranslation("character-dna");
  const idPrefix = useId();
  const codeName = character.code_name;

  const approveMutation = useApproveReference(projectId, codeName);
  const rejectMutation = useRejectReference(projectId, codeName);
  const classifyMutation = useClassifyReference(projectId, codeName);
  const confirmConflictMutation = useConfirmReferenceConflict(projectId, codeName);

  const profile = useMemo(() => extractDnaProfile(character, dna), [character, dna]);
  const references = useMemo(() => profile?.references ?? [], [profile?.references]);
  const rules = useMemo(() => profile?.rules ?? [], [profile?.rules]);

  // The selection is the operator's: a decision (approve, reject, classify) refreshes the profile
  // but keeps both slots, the checklist and the classify form. The page remounts this view when
  // the character changes.
  const [leftAssetId, setLeftAssetId] = useState<string>("");
  const [rightAssetId, setRightAssetId] = useState<string>(initialAssetId ?? "");
  const [compareMode, setCompareMode] = useState<CompareMode>("sideBySide");
  const [wipePercent, setWipePercent] = useState<number>(50);
  const [checkedRuleIds, setCheckedRuleIds] = useState<Record<string, boolean>>({});

  const leftRef =
    references.find((r) => r.asset_id === leftAssetId) ??
    references.find((r) => r.status === "approved");
  const rightRef =
    references.find((r) => r.asset_id === rightAssetId) ??
    references.find((r) => r.status !== "approved" && r.status !== "rejected") ??
    references.find((r) => r.asset_id !== leftRef?.asset_id) ??
    references[0];
  // What the server accepts (character_references.py): only a classified candidate, or a sheet
  // waiting for revalidation, is approved; only an unclassified (legacy) image is classified.
  const canApprove =
    rightRef !== undefined &&
    rightRef.kind !== "legacy" &&
    (rightRef.status === "candidate" || rightRef.status === "needs_revalidation");
  const canClassify = rightRef?.kind === "legacy";

  const [classifyKind, setClassifyKind] = useState<DnaSheetKind>("face_sheet");
  const [classifyOutfitId, setClassifyOutfitId] = useState<string>("");
  const [classifyPropId, setClassifyPropId] = useState<string>("");
  const [classifyPanels, setClassifyPanels] = useState<DnaFacePanel[]>([]);

  // Prefill the classify form when another reference is selected (not when the same one refreshes).
  const rightAssetKey = rightRef?.asset_id;
  useEffect(() => {
    if (!rightRef) return;
    setClassifyKind(
      rightRef.kind === "legacy" || rightRef.kind === "group" ? "canonical" : rightRef.kind,
    );
    setClassifyOutfitId(rightRef.outfit_id ?? profile?.active_outfit_id ?? "");
    setClassifyPropId(rightRef.prop_id ?? profile?.signature_props?.[0]?.id ?? "");
    setClassifyPanels(rightRef.panels ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the selected asset only
  }, [rightAssetKey]);

  const togglePanel = (panel: DnaFacePanel) => {
    setClassifyPanels((prev) =>
      prev.includes(panel) ? prev.filter((p) => p !== panel) : [...prev, panel],
    );
  };

  const handleSaveClassification = () => {
    if (!rightRef) return;
    classifyMutation.mutate({
      assetId: rightRef.asset_id,
      payload: {
        kind: classifyKind,
        outfit_id: classifyKind === "turnaround" ? classifyOutfitId || null : null,
        prop_id: classifyKind === "prop_sheet" ? classifyPropId || null : null,
        panels: classifyKind === "face_sheet" ? classifyPanels : null,
      },
    });
  };

  const disagreements = readDisagreements(rightRef?.check);
  const referenceLabel = (r: DnaReference) =>
    `${t(`references.kind.${r.kind}`)} · ${t(`references.status.${r.status}`)} · ${r.asset_id.slice(0, 12)}`;
  const actionError =
    approveMutation.error ?? rejectMutation.error ?? confirmConflictMutation.error;
  const actionErrorLabel = approveMutation.error
    ? t("actions.approveReference")
    : rejectMutation.error
      ? t("actions.rejectReference")
      : t("actions.confirmConflict");
  const classifyBlocked =
    (classifyKind === "turnaround" && !classifyOutfitId) ||
    (classifyKind === "prop_sheet" && !classifyPropId) ||
    (classifyKind === "face_sheet" && classifyPanels.length === 0);

  return (
    <div
      data-testid="review-compare-view"
      className={cn(
        "flex h-full w-full flex-col overflow-hidden bg-background lg:flex-row",
        className,
      )}
    >
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-card/80 px-4 py-2.5">
          <div>
            <h2 className="text-sm font-bold text-foreground">{t("review.title")}</h2>
            <p className="text-xs text-muted-foreground">{t("review.subtitle")}</p>
          </div>

          <div
            className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
            role="group"
            aria-label={t("review.compareMode")}
          >
            {(
              [
                ["sideBySide", Columns2, t("review.sideBySide"), "compare-mode-side-by-side"],
                ["wipe", SlidersHorizontal, t("review.wipe"), "compare-mode-wipe"],
              ] as const
            ).map(([mode, Icon, label, testId]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={compareMode === mode}
                data-testid={testId}
                onClick={() => setCompareMode(mode)}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  compareMode === mode
                    ? "bg-primary font-semibold text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-3.5" aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid shrink-0 grid-cols-2 gap-3 border-b border-border bg-card/40 px-4 py-2.5 text-xs">
          {(
            [
              ["left", t("review.approvedSlot"), leftRef, setLeftAssetId, "text-success"],
              ["right", t("review.candidateSlot"), rightRef, setRightAssetId, "text-warning"],
            ] as const
          ).map(([side, label, ref, setAsset, tone]) => (
            <div key={side} className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${idPrefix}-${side}`} className={cn("text-xs font-semibold", tone)}>
                {side === "left" ? "A" : "B"} • {label}
              </label>
              <select
                id={`${idPrefix}-${side}`}
                value={ref?.asset_id ?? ""}
                onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setAsset(e.target.value)}
                className="h-8 w-full rounded-lg border border-border bg-background px-2.5 font-mono text-xs"
              >
                <option value="">{t("missingValue")}</option>
                {references.map((r) => (
                  <option key={r.asset_id} value={r.asset_id}>
                    {referenceLabel(r)}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>

        <div className="relative flex flex-1 flex-col items-center justify-center overflow-hidden bg-secondary/40 p-4">
          {references.length === 0 ? (
            <div className="max-w-md space-y-2 rounded-xl border border-dashed border-border/60 p-8 text-center">
              <ImageIcon className="mx-auto size-8 text-muted-foreground/40" aria-hidden="true" />
              <p className="text-xs font-medium text-foreground">{t("references.empty")}</p>
            </div>
          ) : compareMode === "sideBySide" ? (
            <div
              data-testid="compare-side-by-side-stage"
              className="grid h-full min-h-0 w-full grid-cols-2 gap-4"
            >
              <ReferenceViewportPane
                label={`A • ${t("review.approvedSlot")}`}
                reference={leftRef}
                emptyText={t("review.noApproved")}
              />
              <ReferenceViewportPane
                label={`B • ${t("review.candidateSlot")}`}
                reference={rightRef}
                emptyText={t("review.noCandidates")}
              />
            </div>
          ) : (
            <WipeComparisonStage
              leftRef={leftRef}
              rightRef={rightRef}
              wipePercent={wipePercent}
              onWipeChange={setWipePercent}
            />
          )}
        </div>

        {references.length > 0 && (
          <div
            role="group"
            aria-label={t("review.filmstrip")}
            className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-border bg-card/70 px-3 py-1.5 [scrollbar-width:none]"
          >
            {references.map((ref) => {
              const isSelectedRight = rightRef?.asset_id === ref.asset_id;
              return (
                <button
                  key={ref.asset_id}
                  type="button"
                  aria-pressed={isSelectedRight}
                  data-testid={`review-filmstrip-${ref.asset_id}`}
                  onClick={() => setRightAssetId(ref.asset_id)}
                  className={cn(
                    "flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-xs whitespace-nowrap transition-all",
                    isSelectedRight
                      ? "border-primary bg-primary/15 font-semibold text-foreground"
                      : "border-border bg-card/60 text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span
                    className={cn("size-2 rounded-full", STATUS_DOT[ref.status])}
                    aria-hidden="true"
                  />
                  <span>{t(`references.kind.${ref.kind}`)}</span>
                  <span className="sr-only">{t(`references.status.${ref.status}`)}</span>
                  <span className="font-mono text-muted-foreground">
                    {ref.asset_id.slice(0, 8)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <aside className="flex h-full w-full shrink-0 flex-col space-y-4 overflow-y-auto border-l border-border bg-card/60 p-4 lg:w-96 xl:w-[420px]">
        {rightRef && (
          <div
            data-testid="review-decision-card"
            className="space-y-3 rounded-xl border border-border bg-card p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="block font-mono text-xs break-all text-muted-foreground">
                  {rightRef.asset_id}
                </span>
                <span className="text-xs font-bold tracking-wider text-foreground uppercase">
                  {t(`references.kind.${rightRef.kind}`)}
                </span>
              </div>
              <Badge variant="outline" className={cn("text-xs", STATUS_TONE[rightRef.status])}>
                {t(`references.status.${rightRef.status}`)}
              </Badge>
            </div>

            <div className="flex items-center gap-2 pt-1">
              {canApprove && (
                <Button
                  size="sm"
                  data-testid="review-approve-ref-btn"
                  onClick={() => approveMutation.mutate(rightRef.asset_id)}
                  disabled={approveMutation.isPending}
                  variant="outline"
                  className="h-8 flex-1 gap-1.5 border-success/40 bg-success/15 text-xs text-success hover:bg-success/25"
                >
                  <CheckCircle2 className="size-3.5" aria-hidden="true" />
                  {t("references.approveAction")}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                data-testid="review-reject-ref-btn"
                onClick={() => rejectMutation.mutate(rightRef.asset_id)}
                disabled={rejectMutation.isPending || rightRef.status === "rejected"}
                className="h-8 flex-1 gap-1.5 border-destructive/40 text-xs text-destructive hover:bg-destructive/10"
              >
                <XCircle className="size-3.5" aria-hidden="true" />
                {t("references.rejectAction")}
              </Button>
            </div>

            <DnaActionError error={actionError} action={actionErrorLabel} />

            {canClassify && (
              <div className="space-y-2.5 border-t border-border/80 pt-3 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-foreground">
                  <Tag className="size-3.5 text-primary" aria-hidden="true" />
                  <span>{t("references.classifyTitle")}</span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label htmlFor={`${idPrefix}-kind`} className="text-xs text-muted-foreground">
                      {t("references.modal.kind")}
                    </label>
                    <select
                      id={`${idPrefix}-kind`}
                      value={classifyKind}
                      onChange={(e) => setClassifyKind(e.target.value as DnaSheetKind)}
                      className="h-7 w-full rounded border border-border bg-background px-2 text-xs"
                    >
                      <option value="canonical">{t("references.canonical")}</option>
                      <option value="turnaround">{t("references.turnaround")}</option>
                      <option value="face_sheet">{t("references.faceSheet")}</option>
                      <option value="prop_sheet">{t("references.propSheet")}</option>
                    </select>
                  </div>

                  {classifyKind === "turnaround" && (
                    <div className="space-y-1">
                      <label
                        htmlFor={`${idPrefix}-outfit`}
                        className="text-xs text-muted-foreground"
                      >
                        {t("sheetDialog.outfit")}
                      </label>
                      <select
                        id={`${idPrefix}-outfit`}
                        value={classifyOutfitId}
                        onChange={(e) => setClassifyOutfitId(e.target.value)}
                        className="h-7 w-full rounded border border-border bg-background px-2 text-xs"
                      >
                        {(profile?.outfits ?? []).map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name || o.id}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {classifyKind === "prop_sheet" && (
                    <div className="space-y-1">
                      <label htmlFor={`${idPrefix}-prop`} className="text-xs text-muted-foreground">
                        {t("sheetDialog.prop")}
                      </label>
                      <select
                        id={`${idPrefix}-prop`}
                        value={classifyPropId}
                        onChange={(e) => setClassifyPropId(e.target.value)}
                        className="h-7 w-full rounded border border-border bg-background px-2 text-xs"
                      >
                        <option value="">{t("missingValue")}</option>
                        {(profile?.signature_props ?? []).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.description || p.prop_code || p.id}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {classifyKind === "face_sheet" && (
                  <fieldset className="space-y-1">
                    <legend className="text-xs text-muted-foreground">
                      {t("sheet.orthographicTitle")}
                    </legend>
                    <div className="flex flex-wrap gap-1">
                      {FACE_PANELS.map((panel) => {
                        const active = classifyPanels.includes(panel);
                        return (
                          <button
                            key={panel}
                            type="button"
                            aria-pressed={active}
                            onClick={() => togglePanel(panel)}
                            className={cn(
                              "rounded border px-2 py-0.5 text-xs transition-colors",
                              active
                                ? "border-primary bg-primary/20 font-semibold text-primary"
                                : "border-border bg-background/60 text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {t(`references.views.${panel}`)}
                          </button>
                        );
                      })}
                    </div>
                  </fieldset>
                )}

                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="save-classify-btn"
                  onClick={handleSaveClassification}
                  disabled={classifyMutation.isPending || classifyBlocked}
                  className="h-7 w-full text-xs"
                >
                  {t("references.classifyAction")}
                </Button>
                <DnaActionError error={classifyMutation.error} action={t("actions.classify")} />
              </div>
            )}

            {disagreements.length > 0 && (
              <div className="space-y-2 rounded-lg border border-warning/30 bg-warning/10 p-2.5 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-warning">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{t("review.disagreementsTitle")}</span>
                </div>
                <p className="text-muted-foreground">{t("review.disagreementsAdvisory")}</p>
                <ul className="space-y-1.5">
                  {disagreements.map((d, idx) => (
                    <li key={`${d.path}-${idx}`} className="space-y-1 text-muted-foreground">
                      <div className="font-mono text-foreground">{d.path}</div>
                      <div>
                        {t("review.disagreement", { expected: d.expected, seen: d.seen })}
                        {d.why && <span className="block italic">{d.why}</span>}
                      </div>
                      {d.against === "approved" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            confirmConflictMutation.mutate({
                              assetId: rightRef.asset_id,
                              path: d.path,
                            })
                          }
                          disabled={confirmConflictMutation.isPending}
                          className="h-6 border-warning/40 px-2 text-xs text-warning hover:bg-warning/15"
                        >
                          {t("review.confirmConflict")}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <div
          data-testid="manual-qc-checklist"
          className="space-y-2.5 rounded-xl border border-border bg-card p-3.5"
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <h3 className="text-xs font-bold tracking-wider text-foreground uppercase">
              {t("review.checklistTitle")}
            </h3>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("review.checklistDisclaimer")}
          </p>

          {rules.length === 0 ? (
            <p className="py-2 text-xs text-muted-foreground italic">{t("rules.empty")}</p>
          ) : (
            <div className="space-y-1.5 pt-1">
              {rules.map((rule) => {
                const checked = Boolean(checkedRuleIds[rule.rule_id]);
                return (
                  <label
                    key={rule.rule_id}
                    className={cn(
                      "flex cursor-pointer items-start gap-2.5 rounded-lg border p-2 text-xs transition-colors",
                      checked
                        ? "border-success/30 bg-success/5"
                        : "border-border/70 bg-background/50 hover:bg-accent/30",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setCheckedRuleIds((prev) => ({ ...prev, [rule.rule_id]: e.target.checked }))
                      }
                      className="mt-0.5 rounded border-border accent-primary"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono font-semibold text-foreground">
                          {rule.rule_id}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {t(`rules.severityLabel.${rule.severity}`)}
                        </span>
                      </div>
                      <span className="block font-mono text-xs break-words text-muted-foreground">
                        {rule.source_paths.join(", ")}
                      </span>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

function ReferenceViewportPane({
  label,
  reference,
  emptyText,
}: {
  label: string;
  reference?: DnaReference;
  emptyText: string;
}) {
  const { t } = useTranslation("character-dna");
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5 text-xs">
        <span className="font-semibold text-foreground">{label}</span>
        {reference && (
          <span className="text-xs text-muted-foreground">
            {t(`references.kind.${reference.kind}`)} • {t(`references.status.${reference.status}`)}
          </span>
        )}
      </div>
      <div className="flex flex-1 items-center justify-center overflow-hidden bg-muted/20 p-3">
        {reference ? (
          <DnaAssetImage
            assetId={reference.asset_id}
            alt={`${label}: ${t(`references.kind.${reference.kind}`)}`}
            className="max-h-full max-w-full rounded object-contain"
          />
        ) : (
          <span className="text-xs text-muted-foreground">{emptyText}</span>
        )}
      </div>
    </div>
  );
}

function WipeComparisonStage({
  leftRef,
  rightRef,
  wipePercent,
  onWipeChange,
}: {
  leftRef?: DnaReference;
  rightRef?: DnaReference;
  wipePercent: number;
  onWipeChange: (val: number) => void;
}) {
  const { t } = useTranslation("character-dna");
  const sliderId = useId();
  const short = (ref?: DnaReference) =>
    ref ? `${t(`references.kind.${ref.kind}`)} (${ref.asset_id.slice(0, 8)})` : t("missingValue");

  return (
    <div
      data-testid="compare-wipe-stage"
      className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm"
    >
      <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5 text-xs">
        <span className="font-medium text-success">A: {short(leftRef)}</span>
        <div className="flex w-56 items-center gap-2">
          <label htmlFor={sliderId} className="shrink-0 text-xs text-muted-foreground">
            {t("review.wipe")}
          </label>
          <input
            id={sliderId}
            type="range"
            min={0}
            max={100}
            value={wipePercent}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              onWipeChange(Number(e.target.value))
            }
            className="w-full cursor-pointer accent-primary"
          />
          <span className="w-9 text-right font-mono text-xs text-foreground">{wipePercent}%</span>
        </div>
        <span className="font-medium text-warning">B: {short(rightRef)}</span>
      </div>

      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-card p-4">
        {rightRef ? (
          <DnaAssetImage
            assetId={rightRef.asset_id}
            alt={`B: ${short(rightRef)}`}
            className="max-h-full max-w-full object-contain select-none"
          />
        ) : (
          <div className="text-xs text-muted-foreground">{t("review.noCandidates")}</div>
        )}

        {leftRef && (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden bg-card p-4"
            style={{ clipPath: `inset(0 ${100 - wipePercent}% 0 0)` }}
          >
            <DnaAssetImage
              assetId={leftRef.asset_id}
              alt={`A: ${short(leftRef)}`}
              className="max-h-full max-w-full object-contain select-none"
            />
          </div>
        )}

        <div
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-primary shadow-md"
          style={{ left: `${wipePercent}%` }}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
