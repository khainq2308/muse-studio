import { Check, Download, Image as ImageIcon, Pin, Ruler, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import {
  type CharacterDnaOut,
  type DnaFacePanel,
  type DnaReference,
  useApproveReference,
  useImportLegacyReferences,
} from "@/features/character-dna/api";
import { DnaActionError } from "@/features/character-dna/components/dna-action-error";
import { DnaAssetImage } from "@/features/character-dna/components/dna-asset-image";
import type { SheetGenerateRequest } from "@/features/character-dna/components/sheet-generate-dialog";
import {
  extractDnaProfile,
  FACE_PANELS,
  isDnaShortcutBlocked,
  resolveApproximateColorSwatch,
  resolvePanelReferences,
} from "@/features/character-dna/dna-utils";
import { cn } from "@/lib/utils";

interface CharacterStageCanvasProps {
  projectId: string;
  character: StoryBibleEntity;
  dna?: CharacterDnaOut;
  /** Opens the sheet generation dialog (owned by the page). */
  onGenerateSheet: (request: SheetGenerateRequest) => void;
  className?: string;
}

type StageSlotKey = "canonical" | "turnaround" | DnaFacePanel;

/** The approved reference that matches, else a candidate (never a rejected one). */
function pickReference(
  references: readonly DnaReference[],
  matches: (r: DnaReference) => boolean,
): DnaReference | undefined {
  return (
    references.find((r) => matches(r) && r.status === "approved") ??
    references.find((r) => matches(r) && r.status !== "rejected")
  );
}

export function CharacterStageCanvas({
  projectId,
  character,
  dna,
  onGenerateSheet,
  className,
}: CharacterStageCanvasProps) {
  const { t } = useTranslation("character-dna");
  const codeName = character.code_name;

  const importMutation = useImportLegacyReferences(projectId, codeName);
  const approveMutation = useApproveReference(projectId, codeName);

  const [showGuides, setShowGuides] = useState(true);
  const [showPins, setShowPins] = useState(true);
  const [selectedSlot, setSelectedSlot] = useState<StageSlotKey>("front");
  const [selectedOutfitId, setSelectedOutfitId] = useState<string>("");

  const profile = useMemo(() => extractDnaProfile(character, dna), [character, dna]);
  const references = useMemo(() => profile?.references ?? [], [profile?.references]);
  const panelMap = useMemo(() => resolvePanelReferences(references), [references]);
  const outfits = useMemo(() => profile?.outfits ?? [], [profile?.outfits]);

  const activeOutfit = useMemo(
    () =>
      outfits.find((o) => o.id === selectedOutfitId) ??
      outfits.find((o) => o.id === profile?.active_outfit_id) ??
      outfits[0],
    [outfits, selectedOutfitId, profile?.active_outfit_id],
  );

  const canonicalRef = useMemo(
    () => pickReference(references, (r) => r.kind === "canonical"),
    [references],
  );
  const turnaroundRef = useMemo(
    () =>
      pickReference(references, (r) => r.kind === "turnaround" && r.outfit_id === activeOutfit?.id),
    [references, activeOutfit],
  );

  const headToBody =
    typeof profile?.physical?.head_to_body === "number" ? profile.physical.head_to_body : null;
  const heightCm =
    typeof profile?.physical?.height_cm === "number" ? profile.physical.height_cm : null;

  // A slot shows only its own reference: an empty angle never borrows the canonical image.
  const activeSlotReference =
    selectedSlot === "canonical"
      ? canonicalRef
      : selectedSlot === "turnaround"
        ? turnaroundRef
        : panelMap[selectedSlot];

  const slotRequest = (slot: StageSlotKey): SheetGenerateRequest =>
    slot === "canonical"
      ? { kind: "canonical" }
      : slot === "turnaround"
        ? { kind: "turnaround" }
        : { kind: "face_sheet", panels: [slot] };

  const activeSlotTitle =
    selectedSlot === "canonical"
      ? t("sheet.canonicalTitle")
      : selectedSlot === "turnaround"
        ? t("sheet.turnaroundTitle")
        : `${FACE_PANELS.indexOf(selectedSlot) + 1}. ${t(`references.views.${selectedSlot}`)}`;

  // Color model chips strictly from real profile values.
  const colorModelItems = useMemo(() => {
    if (!profile) return [];
    const items: Array<{ label: string; value: string; swatch: string | null }> = [];
    const addIfPresent = (label: string, raw: string | undefined | null) => {
      const text = raw?.trim();
      if (!text) return;
      items.push({ label, value: text, swatch: resolveApproximateColorSwatch(text) });
    };
    addIfPresent(t("editor.faceHair.hairColor"), profile.hair?.color);
    addIfPresent(t("editor.faceHair.eyeColor"), profile.face?.eyes?.color);
    addIfPresent(t("editor.physical.skinTone"), profile.physical?.skin_tone);
    if (activeOutfit) {
      addIfPresent(t("editor.outfits.outerwear"), activeOutfit.outerwear);
      addIfPresent(t("editor.outfits.upperBody"), activeOutfit.upper);
      addIfPresent(t("editor.outfits.lowerBody"), activeOutfit.lower);
      addIfPresent(t("editor.outfits.footwear"), activeOutfit.footwear);
    }
    return items;
  }, [profile, activeOutfit, t]);

  const signatureProps = profile?.signature_props ?? [];
  const signatureStrands = profile?.hair?.signature_strands ?? [];
  const calloutCount = signatureProps.length + signatureStrands.length;
  const hasCallouts = calloutCount > 0;
  const backViewText = profile?.hair?.views?.back || activeOutfit?.back_view;

  // Head-unit guide lines only when head_to_body is a real number.
  const guideUnitCount = headToBody !== null ? Math.min(9, Math.max(2, Math.round(headToBody))) : 0;

  // Keys 1–5 select a face angle.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isDnaShortcutBlocked(e)) return;
      const num = Number.parseInt(e.key, 10);
      const panel = num >= 1 && num <= 5 ? FACE_PANELS[num - 1] : undefined;
      if (panel) {
        e.preventDefault();
        setSelectedSlot(panel);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const slotDot = (ref: DnaReference | undefined) =>
    cn(
      "size-1.5 shrink-0 rounded-full",
      ref?.status === "approved" ? "bg-success" : ref ? "bg-warning" : "bg-muted-foreground/40",
    );

  return (
    <section
      aria-label={t("sheet.title")}
      className={cn(
        "relative flex h-full flex-col justify-between overflow-hidden bg-secondary/40 p-2.5 text-foreground select-none",
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.08]"
        style={{
          backgroundImage:
            "radial-gradient(currentColor 1px, transparent 1px), linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
          backgroundSize: "24px 24px, 96px 96px, 96px 96px",
        }}
      />

      {/* Top HUD: name, proportions, outfit; overlay toggles and legacy import. */}
      <div className="relative z-20 flex shrink-0 items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-2 rounded-xl border border-border bg-card/95 px-2.5 py-1 text-xs shadow-2xs backdrop-blur-md">
          <span className="shrink-0 font-semibold text-foreground">{character.display_name}</span>
          {(headToBody !== null || heightCm !== null) && (
            <>
              <span className="shrink-0 text-muted-foreground/40" aria-hidden="true">
                •
              </span>
              <span className="shrink-0 font-mono font-medium text-info">
                {[
                  headToBody !== null ? t("lineup.headsUnit", { count: headToBody }) : null,
                  heightCm !== null ? t("lineup.heightCmUnit", { cm: heightCm }) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </>
          )}
          {outfits.length > 0 && (
            <>
              <span className="shrink-0 text-muted-foreground/40" aria-hidden="true">
                •
              </span>
              <label className="flex shrink-0 items-center gap-1 text-muted-foreground">
                <span>{t("rail.wardrobe")}:</span>
                <select
                  value={activeOutfit?.id ?? ""}
                  onChange={(e) => setSelectedOutfitId(e.target.value)}
                  className="max-w-[110px] cursor-pointer truncate bg-transparent font-medium text-foreground focus:outline-none"
                >
                  {outfits.map((outfit) => (
                    <option key={outfit.id} value={outfit.id} className="bg-card text-foreground">
                      {outfit.name || outfit.id}
                      {outfit.id === profile?.active_outfit_id
                        ? ` (${t("editor.outfits.activeLabel")})`
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5 rounded-xl border border-border bg-card/95 p-0.5 text-xs shadow-2xs backdrop-blur-md">
          {headToBody !== null && (
            <button
              type="button"
              aria-pressed={showGuides}
              onClick={() => setShowGuides((v) => !v)}
              title={t("sheet.guidelinesToggle")}
              className={cn(
                "flex items-center gap-1 rounded-lg px-2 py-0.5 font-medium transition-colors",
                showGuides
                  ? "bg-accent font-semibold text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <Ruler className="size-3.5" aria-hidden="true" />
              <span className="hidden min-[1360px]:inline">{t("sheet.guidelinesToggle")}</span>
            </button>
          )}

          <button
            type="button"
            aria-pressed={showPins}
            aria-label={t("sheet.calloutsTitle")}
            onClick={() => setShowPins((v) => !v)}
            title={t("sheet.calloutsTitle")}
            className={cn(
              "flex items-center gap-1 rounded-lg px-2 py-0.5 font-medium transition-colors",
              showPins
                ? "bg-accent font-semibold text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <Pin className="size-3.5" aria-hidden="true" />
            <span>{calloutCount}</span>
          </button>

          {references.length === 0 && (character.reference_asset_ids?.length ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => importMutation.mutate()}
              disabled={importMutation.isPending}
              title={t("references.importLegacy")}
              className="flex items-center gap-1 rounded-lg px-2 py-0.5 font-medium text-info transition-colors hover:bg-accent/60"
            >
              <Download className="size-3.5" aria-hidden="true" />
              <span className="hidden min-[1360px]:inline">{t("references.importLegacy")}</span>
            </button>
          )}
        </div>
      </div>

      <DnaActionError
        error={importMutation.error ?? approveMutation.error}
        action={importMutation.error ? t("actions.importLegacy") : t("actions.approveReference")}
        className="relative z-20 mt-1.5 rounded-lg bg-card/95 px-2.5 py-1"
      />

      {/* Center artwork viewport. */}
      <div className="relative flex min-h-[220px] flex-1 items-center justify-center py-2 pr-2 pl-16">
        {showGuides && guideUnitCount > 0 && (
          <div
            aria-hidden="true"
            data-testid="proportional-head-guides"
            className="pointer-events-none absolute inset-x-2 inset-y-2 z-10 flex flex-col justify-between"
          >
            {Array.from({ length: guideUnitCount + 1 }, (_, idx) => {
              const unitFromBottom = guideUnitCount - idx;
              const isTop = idx === 0;
              const isGround = unitFromBottom === 0;
              const label = isTop ? `${headToBody} H` : `${unitFromBottom}.0 H`;
              return (
                <div
                  key={idx}
                  className={cn(
                    "flex w-full items-end justify-start border-b pb-0.5 font-mono text-xs",
                    isGround
                      ? "border-info/60 font-semibold text-info"
                      : isTop
                        ? "border-dashed border-info/45 text-info"
                        : "border-dashed border-foreground/15 text-muted-foreground",
                  )}
                >
                  <span className="rounded border border-border/80 bg-card/95 px-1 py-0 shadow-2xs">
                    {label}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <div className="relative z-20 flex max-w-full flex-col items-center justify-center gap-3.5 lg:flex-row">
          <div className="flex flex-col items-center">
            {/* The image grows with the window (beside the callouts) so the sheet can be read,
                and the panel hugs it whatever its shape; a fixed 13rem box left a model sheet
                tiny in the middle of the canvas. The empty state keeps a panel of that size. */}
            <div
              className={cn(
                "relative flex min-h-44 min-w-52 flex-col items-center justify-center overflow-hidden rounded-xl border border-border bg-card shadow-xl",
                !activeSlotReference?.asset_id &&
                  "h-[clamp(11rem,48dvh,28rem)] w-[clamp(13rem,26vw,26rem)]",
              )}
            >
              <DnaAssetImage
                assetId={activeSlotReference?.asset_id}
                alt={`${character.display_name} — ${activeSlotTitle}`}
                className="max-h-[clamp(11rem,48dvh,28rem)] max-w-[clamp(13rem,26vw,26rem)] object-contain p-2"
                empty={
                  <div className="flex flex-col items-center justify-center space-y-2.5 p-6 text-center text-xs text-muted-foreground">
                    <div className="flex size-12 items-center justify-center rounded-2xl border border-border bg-muted">
                      <ImageIcon className="size-6 text-muted-foreground/60" aria-hidden="true" />
                    </div>
                    <p className="font-medium text-foreground">{t("sheet.noPanelImage")}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!profile}
                      onClick={() => onGenerateSheet(slotRequest(selectedSlot))}
                      className="h-7 gap-1 text-xs"
                    >
                      <Sparkles className="size-3" aria-hidden="true" />
                      {t("references.generateSheet")}
                    </Button>
                  </div>
                }
              />
            </div>

            <div className="mt-1.5 flex items-center gap-1.5 rounded-full border border-border bg-card/95 px-2.5 py-0.5 text-xs shadow-2xs backdrop-blur-md">
              <span className="font-semibold text-foreground">{activeSlotTitle}</span>
              {activeSlotReference ? (
                <>
                  <Badge
                    variant="outline"
                    className={cn(
                      "px-1.5 py-0 font-mono text-xs",
                      activeSlotReference.status === "approved"
                        ? "border-success/30 bg-success/15 text-success"
                        : "border-warning/30 bg-warning/15 text-warning",
                    )}
                  >
                    {t(`references.status.${activeSlotReference.status}`)}
                  </Badge>
                  {activeSlotReference.status !== "approved" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => approveMutation.mutate(activeSlotReference.asset_id)}
                      disabled={approveMutation.isPending}
                      className="h-5 gap-1 border-success/40 px-1.5 text-xs text-success hover:bg-success/15"
                    >
                      <Check className="size-3" aria-hidden="true" />
                      {t("references.approveAction")}
                    </Button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  disabled={!profile}
                  onClick={() => onGenerateSheet(slotRequest(selectedSlot))}
                  className="text-xs font-medium text-info hover:underline disabled:opacity-50"
                >
                  + {t("sheet.generateAngle")}
                </button>
              )}
            </div>
          </div>

          {/* Callouts strictly bound to real signature_props and signature_strands. */}
          {showPins && (
            <section
              aria-label={t("sheet.calloutsTitle")}
              data-testid="detail-callouts-section"
              className={cn("flex max-w-[210px] flex-col gap-1.5", !hasCallouts && "sr-only")}
            >
              {!hasCallouts ? (
                <div data-testid="no-callouts-message">{t("sheet.noCallouts")}</div>
              ) : (
                <>
                  {signatureProps.map((prop) => (
                    <div
                      key={prop.id}
                      data-testid={`callout-prop-${prop.id}`}
                      className="flex items-start gap-2 rounded-lg border border-l-2 border-border border-l-info bg-card/95 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur-md"
                    >
                      <span
                        className="mt-1 size-1.5 shrink-0 rounded-full bg-info"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-foreground">
                          {prop.description || prop.prop_code || prop.id}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {t("sheet.propAnchor", {
                            part: t(`anchor.part.${prop.default_anchor.body_part}`),
                            side: t(`anchor.side.${prop.default_anchor.side}`),
                          })}
                        </div>
                      </div>
                    </div>
                  ))}

                  {signatureStrands.map((strand, idx) => (
                    <div
                      key={`${idx}-${strand}`}
                      data-testid={`callout-strand-${idx}`}
                      className="flex items-start gap-2 rounded-lg border border-l-2 border-border border-l-warning bg-card/95 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur-md"
                    >
                      <span
                        className="mt-1 size-1.5 shrink-0 rounded-full bg-warning"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-foreground">
                          {t("sheet.strandCallout")} #{idx + 1}
                        </div>
                        <div className="line-clamp-2 text-xs text-muted-foreground">{strand}</div>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </section>
          )}
        </div>
      </div>

      {(colorModelItems.length > 0 || backViewText) && (
        <div className="relative z-20 mb-1 flex max-w-full shrink-0 items-center justify-between gap-2">
          {colorModelItems.length > 0 && (
            <div
              aria-label={t("sheet.colorModelTitle")}
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card/95 px-2 py-1 shadow-2xs backdrop-blur-md"
            >
              <span className="text-xs font-medium text-muted-foreground">
                {t("sheet.colorModelTitle")}:
              </span>
              <div className="flex items-center gap-1">
                {colorModelItems.map((item) => (
                  <span
                    key={`${item.label}-${item.value}`}
                    role="img"
                    aria-label={`${item.label}: ${item.value}`}
                    data-testid={item.swatch ? `color-swatch-${item.value}` : undefined}
                    style={item.swatch ? { backgroundColor: item.swatch } : undefined}
                    title={`${item.label}: ${item.value}`}
                    className={cn(
                      "size-3.5 shrink-0 cursor-help rounded-full border border-foreground/30 shadow-2xs",
                      !item.swatch && "bg-muted",
                    )}
                  />
                ))}
              </div>
            </div>
          )}

          {backViewText && (
            <div
              className="flex min-w-0 flex-1 items-center overflow-hidden rounded-lg border border-border bg-card/95 px-2.5 py-1 text-xs shadow-2xs backdrop-blur-md"
              title={`${t("sheet.backViewSpecTitle")}: ${backViewText}`}
            >
              <span className="mr-1.5 shrink-0 font-semibold text-muted-foreground">
                {t("sheet.backViewSpecTitle")}:
              </span>
              <span className="min-w-0 flex-1 truncate text-foreground">{backViewText}</span>
            </div>
          )}
        </div>
      )}

      {/* Bottom dock: canonical, turnaround and the five standard face angles. */}
      <div className="relative z-20 flex shrink-0 items-center justify-center">
        <div
          role="group"
          aria-label={t("sheet.orthographicTitle")}
          className="flex max-w-full items-center gap-0.5 overflow-x-auto rounded-xl border border-border bg-card/95 p-0.5 shadow-md backdrop-blur-md [scrollbar-width:none]"
        >
          {(["canonical", "turnaround"] as const).map((slot) => {
            const ref = slot === "canonical" ? canonicalRef : turnaroundRef;
            const title =
              slot === "canonical" ? t("sheet.canonicalTitle") : t("sheet.turnaroundTitle");
            return (
              <button
                key={slot}
                type="button"
                aria-pressed={selectedSlot === slot}
                onClick={() => setSelectedSlot(slot)}
                title={title}
                className={cn(
                  "flex shrink-0 items-center gap-1 rounded-lg border px-1.5 py-0.5 text-xs font-medium transition-all",
                  selectedSlot === slot
                    ? "border-transparent bg-primary font-semibold text-primary-foreground shadow-2xs"
                    : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <span className={slotDot(ref)} aria-hidden="true" />
                <span className="hidden min-[1360px]:inline">{title}</span>
                <span className="inline min-[1360px]:hidden" aria-hidden="true">
                  {t(`sheet.short.${slot}`)}
                </span>
              </button>
            );
          })}

          <div className="mx-0.5 h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />

          {FACE_PANELS.map((panel, index) => {
            const ref = panelMap[panel];
            const isSelected = selectedSlot === panel;
            const fullTitle = `${index + 1}. ${t(`references.views.${panel}`)}`;
            return (
              <button
                key={panel}
                type="button"
                aria-pressed={isSelected}
                aria-label={fullTitle}
                data-testid={`face-panel-slot-${panel}`}
                title={fullTitle}
                onClick={() => setSelectedSlot(panel)}
                className={cn(
                  "flex shrink-0 items-center gap-0.5 rounded-lg border px-1 py-0.5 text-xs font-medium transition-all min-[1360px]:gap-1 min-[1360px]:px-1.5",
                  isSelected
                    ? "border-transparent bg-primary font-semibold text-primary-foreground shadow-2xs"
                    : ref
                      ? "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                      : "border-dashed border-border text-muted-foreground/70 hover:bg-accent/40 hover:text-foreground",
                )}
              >
                {ref && <span className={slotDot(ref)} aria-hidden="true" />}
                <span className="font-mono">{index + 1}</span>
                <span className="ml-0.5 hidden min-[1360px]:inline">
                  {t(`references.views.${panel}`)}
                </span>
                <span className="ml-0.5 inline min-[1360px]:hidden" aria-hidden="true">
                  {t(`sheet.short.${panel}`)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
