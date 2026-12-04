import { LoaderCircle, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConnections } from "@/entities/connection/api";
import { DEFAULT_IMAGE_MODEL } from "@/entities/reference-image/state";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import {
  type DnaFacePanel,
  type DnaProfileV2,
  type DnaSheetKind,
  useGenerateCharacterSheet,
} from "@/features/character-dna/api";
import { DnaActionError } from "@/features/character-dna/components/dna-action-error";
import { approvedSignatureProps, FACE_PANELS } from "@/features/character-dna/dna-utils";
import { cn } from "@/lib/utils";

const FIELD_CLASS =
  "flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-xs shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60";
/** `CharacterSheetGenerateIn.count`: up to three canonical candidates; one of every other kind. */
const MAX_CANONICAL_COUNT = 3;

export interface SheetGenerateRequest {
  kind: DnaSheetKind;
  panels?: DnaFacePanel[];
}

interface SheetGenerateDialogProps {
  projectId: string;
  character: StoryBibleEntity;
  profile: DnaProfileV2;
  /** The sheet to prefill; `null` keeps the dialog closed. */
  request: SheetGenerateRequest | null;
  onClose: () => void;
}

/**
 * Draws a typed sheet of a version-2 character (`POST .../sheets`, 202): the operator picks the
 * kind, its outfit or signature prop, the muse2api connection and image model, and sees what the
 * request spends before confirming. The jobs it stages are followed by `SheetJobsStatus`.
 */
export function SheetGenerateDialog({
  projectId,
  character,
  profile,
  request,
  onClose,
}: SheetGenerateDialogProps) {
  const open = request !== null;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {request && (
        <SheetGenerateForm
          projectId={projectId}
          character={character}
          profile={profile}
          request={request}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

function SheetGenerateForm({
  projectId,
  character,
  profile,
  request,
  onClose,
}: SheetGenerateDialogProps & { request: SheetGenerateRequest }) {
  const { t } = useTranslation("character-dna");
  const idPrefix = useId();
  const generate = useGenerateCharacterSheet(projectId, character.code_name);
  const connections = useConnections();
  const imageConnections = useMemo(
    () => (connections.data ?? []).filter((c) => c.provider_type === "muse2api" && c.enabled),
    [connections.data],
  );
  const props = useMemo(() => approvedSignatureProps(profile), [profile]);

  const [kind, setKind] = useState<DnaSheetKind>(request.kind);
  const [connectionId, setConnectionId] = useState("");
  const [modelId, setModelId] = useState(DEFAULT_IMAGE_MODEL);
  const [outfitId, setOutfitId] = useState(profile.active_outfit_id);
  const [propId, setPropId] = useState(props[0]?.id ?? "");
  const [count, setCount] = useState(1);
  const [panels, setPanels] = useState<DnaFacePanel[]>(
    request.panels?.length ? request.panels : [...FACE_PANELS],
  );

  const { reset } = generate;
  useEffect(() => reset(), [kind, reset]);

  const selectedConnection =
    imageConnections.find((c) => c.id === connectionId)?.id ?? imageConnections[0]?.id ?? "";
  const references = profile.references ?? [];
  const hasApprovedCanonical = references.some(
    (r) => r.kind === "canonical" && r.status === "approved",
  );
  const images = kind === "canonical" ? count : 1;

  // The backend refuses these requests (409/422); say why before anything is spent.
  const blockedReason = connections.isPending
    ? null
    : imageConnections.length === 0
      ? t("sheetDialog.blocked.noConnection")
      : references.length === 0
        ? t("sheetDialog.blocked.noReferences")
        : kind !== "canonical" && !hasApprovedCanonical
          ? t("sheetDialog.blocked.noCanonical")
          : kind === "prop_sheet" && props.length === 0
            ? t("sheetDialog.blocked.noApprovedProp")
            : kind === "face_sheet" && panels.length === 0
              ? t("sheetDialog.blocked.noPanels")
              : null;

  const handleSubmit = () => {
    if (blockedReason || !selectedConnection) return;
    generate.mutate(
      {
        connection_id: selectedConnection,
        model_id: modelId.trim() || DEFAULT_IMAGE_MODEL,
        kind,
        count: images,
        outfit_id: kind === "turnaround" ? outfitId : null,
        prop_id: kind === "prop_sheet" ? propId : null,
        panels: kind === "face_sheet" ? panels : null,
      },
      { onSuccess: onClose },
    );
  };

  const togglePanel = (panel: DnaFacePanel) =>
    setPanels((prev) =>
      prev.includes(panel)
        ? prev.filter((p) => p !== panel)
        : FACE_PANELS.filter((p) => p === panel || prev.includes(p)),
    );

  return (
    <DialogContent
      className="sm:max-w-md"
      closeLabel={t("references.modal.cancel")}
      onInteractOutside={(event) => generate.isPending && event.preventDefault()}
      onEscapeKeyDown={(event) => generate.isPending && event.preventDefault()}
    >
      <DialogHeader>
        <DialogTitle className="text-sm">{t("references.modal.title")}</DialogTitle>
        <DialogDescription className="text-xs">
          {t("sheetDialog.description", { name: character.display_name })}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3 text-xs">
        <div className="space-y-1.5">
          <label htmlFor={`${idPrefix}-kind`} className="font-medium">
            {t("references.modal.kind")}
          </label>
          <select
            id={`${idPrefix}-kind`}
            value={kind}
            disabled={generate.isPending}
            onChange={(e) => setKind(e.target.value as DnaSheetKind)}
            className={FIELD_CLASS}
          >
            <option value="canonical">{t("references.canonical")}</option>
            <option value="face_sheet">{t("references.faceSheet")}</option>
            <option value="turnaround">{t("references.turnaround")}</option>
            <option value="prop_sheet">{t("references.propSheet")}</option>
          </select>
        </div>

        {kind === "canonical" && (
          <div className="space-y-1.5">
            <label htmlFor={`${idPrefix}-count`} className="font-medium">
              {t("references.modal.count")}
            </label>
            <select
              id={`${idPrefix}-count`}
              value={count}
              disabled={generate.isPending}
              onChange={(e) => setCount(Number(e.target.value))}
              className={FIELD_CLASS}
            >
              {Array.from({ length: MAX_CANONICAL_COUNT }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
        )}

        {kind === "turnaround" && (
          <div className="space-y-1.5">
            <label htmlFor={`${idPrefix}-outfit`} className="font-medium">
              {t("sheetDialog.outfit")}
            </label>
            <select
              id={`${idPrefix}-outfit`}
              value={outfitId}
              disabled={generate.isPending}
              onChange={(e) => setOutfitId(e.target.value)}
              className={FIELD_CLASS}
            >
              {profile.outfits.map((outfit) => (
                <option key={outfit.id} value={outfit.id}>
                  {outfit.name || outfit.id}
                </option>
              ))}
            </select>
          </div>
        )}

        {kind === "prop_sheet" && props.length > 0 && (
          <div className="space-y-1.5">
            <label htmlFor={`${idPrefix}-prop`} className="font-medium">
              {t("sheetDialog.prop")}
            </label>
            <select
              id={`${idPrefix}-prop`}
              value={propId}
              disabled={generate.isPending}
              onChange={(e) => setPropId(e.target.value)}
              className={FIELD_CLASS}
            >
              {props.map((prop) => (
                <option key={prop.id} value={prop.id}>
                  {prop.description || prop.prop_code || prop.id}
                </option>
              ))}
            </select>
          </div>
        )}

        {kind === "face_sheet" && (
          <fieldset className="space-y-1.5">
            <legend className="font-medium">{t("sheet.orthographicTitle")}</legend>
            <div className="flex flex-wrap gap-1">
              {FACE_PANELS.map((panel) => {
                const active = panels.includes(panel);
                return (
                  <button
                    key={panel}
                    type="button"
                    aria-pressed={active}
                    disabled={generate.isPending}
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

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor={`${idPrefix}-conn`} className="font-medium">
              {t("references.modal.connection")}
            </label>
            <select
              id={`${idPrefix}-conn`}
              value={selectedConnection}
              disabled={generate.isPending || imageConnections.length === 0}
              onChange={(e) => setConnectionId(e.target.value)}
              className={FIELD_CLASS}
            >
              {imageConnections.map((conn) => (
                <option key={conn.id} value={conn.id}>
                  {conn.name || conn.id}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`${idPrefix}-model`} className="font-medium">
              {t("sheetDialog.model")}
            </label>
            <input
              id={`${idPrefix}-model`}
              value={modelId}
              maxLength={128}
              disabled={generate.isPending}
              onChange={(e) => setModelId(e.target.value)}
              className={FIELD_CLASS}
            />
          </div>
        </div>

        {blockedReason ? (
          <p role="status" className="text-muted-foreground">
            {blockedReason}
          </p>
        ) : (
          <p className="flex items-start gap-2 rounded-md border border-border bg-secondary p-2.5">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
            {t("sheetDialog.cost", { count: images })}
          </p>
        )}

        <DnaActionError error={generate.error} action={t("actions.generateSheet")} />
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
        <Button
          variant="outline"
          size="sm"
          onClick={onClose}
          disabled={generate.isPending}
          className="text-xs"
        >
          {t("references.modal.cancel")}
        </Button>
        <Button
          size="sm"
          onClick={handleSubmit}
          disabled={Boolean(blockedReason) || connections.isPending || generate.isPending}
          className="gap-1.5 text-xs"
        >
          {generate.isPending ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles className="size-3.5" aria-hidden="true" />
          )}
          {generate.isPending
            ? t("references.generating")
            : t("sheetDialog.submit", { count: images })}
        </Button>
      </div>
    </DialogContent>
  );
}
