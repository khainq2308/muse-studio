import { CheckCircle2, Download, Image as ImageIcon, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import {
  type CharacterDnaOut,
  type DnaReference,
  useApproveReference,
  useImportLegacyReferences,
} from "@/features/character-dna/api";
import { DnaActionError } from "@/features/character-dna/components/dna-action-error";
import { DnaAssetImage } from "@/features/character-dna/components/dna-asset-image";
import type { SheetGenerateRequest } from "@/features/character-dna/components/sheet-generate-dialog";
import { extractDnaProfile } from "@/features/character-dna/dna-utils";
import { cn } from "@/lib/utils";

interface CharacterReferencesPanelProps {
  projectId: string;
  character: StoryBibleEntity;
  dna?: CharacterDnaOut;
  /** Opens the sheet generation dialog (owned by the page). */
  onGenerateSheet: (request: SheetGenerateRequest) => void;
  className?: string;
}

const STATUS_RANK: Record<DnaReference["status"], number> = {
  approved: 0,
  needs_revalidation: 1,
  candidate: 1,
  rejected: 2,
};

export function CharacterReferencesPanel({
  projectId,
  character,
  dna,
  onGenerateSheet,
  className,
}: CharacterReferencesPanelProps) {
  const { t } = useTranslation("character-dna");
  const codeName = character.code_name;

  const importMutation = useImportLegacyReferences(projectId, codeName);
  const approveMutation = useApproveReference(projectId, codeName);

  const profile = extractDnaProfile(character, dna);
  const references = [...(profile?.references ?? [])].sort(
    (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status],
  );
  const canImport = references.length === 0 && (character.reference_asset_ids?.length ?? 0) > 0;

  return (
    <div className={cn("flex h-full flex-col border-l border-border bg-card/40", className)}>
      <div className="flex items-center justify-between border-b border-border bg-card/60 p-3.5">
        <div>
          <h3 className="text-xs font-semibold tracking-wider text-foreground uppercase">
            {t("references.title")}
          </h3>
          <span className="text-xs text-muted-foreground">
            {t("references.count", { count: references.length })}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {canImport && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => importMutation.mutate()}
              disabled={importMutation.isPending}
              className="h-7 gap-1 text-xs"
            >
              <Download className="size-3" aria-hidden="true" />
              {t("references.importLegacy")}
            </Button>
          )}

          <Button
            size="sm"
            disabled={!profile}
            onClick={() => onGenerateSheet({ kind: "turnaround" })}
            className="h-7 gap-1 text-xs shadow-sm"
          >
            <Sparkles className="size-3" aria-hidden="true" />
            {t("references.generateSheet")}
          </Button>
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        <DnaActionError
          error={importMutation.error ?? approveMutation.error}
          action={importMutation.error ? t("actions.importLegacy") : t("actions.approveReference")}
        />

        {references.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed p-8 text-center text-xs text-muted-foreground">
            <ImageIcon className="mb-2 size-8 text-muted-foreground/40" aria-hidden="true" />
            <p className="font-medium text-foreground">{t("references.empty")}</p>
            <p className="mt-1 text-xs">
              {canImport ? t("references.emptyHintImport") : t("references.emptyHint")}
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-2 gap-2.5">
            {references.map((ref) => (
              <li key={ref.asset_id}>
                <ReferenceCard
                  reference={ref}
                  onApprove={() => approveMutation.mutate(ref.asset_id)}
                  isApproving={approveMutation.isPending}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ReferenceCard({
  reference,
  onApprove,
  isApproving,
}: {
  reference: DnaReference;
  onApprove: () => void;
  isApproving: boolean;
}) {
  const { t } = useTranslation("character-dna");
  const kindLabel = t(`references.kind.${reference.kind}`);

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-border bg-muted/30 px-2 py-1.5">
        <Badge
          variant="secondary"
          className="border border-border/80 bg-card px-1 py-0 text-xs font-medium text-foreground shadow-2xs"
        >
          {kindLabel}
        </Badge>
        <Badge
          variant="outline"
          className={cn(
            "shrink-0 gap-0.5 px-1 py-0 text-xs font-medium",
            reference.status === "approved" && "border-success/30 bg-success/15 text-success",
            reference.status === "rejected" &&
              "border-destructive/30 bg-destructive/15 text-destructive",
            (reference.status === "candidate" || reference.status === "needs_revalidation") &&
              "border-warning/30 bg-warning/15 text-warning",
          )}
        >
          {reference.status === "approved" && (
            <CheckCircle2 className="size-2.5" aria-hidden="true" />
          )}
          {t(`references.status.${reference.status}`)}
        </Badge>
      </div>

      <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-muted/50 p-1.5">
        <DnaAssetImage
          assetId={reference.asset_id}
          alt={kindLabel}
          className="max-h-full max-w-full rounded object-contain"
        />
      </div>

      <div className="flex flex-col gap-1.5 border-t border-border bg-muted/20 p-2.5 text-xs">
        <div
          className="font-mono text-xs leading-snug break-words text-muted-foreground"
          title={reference.asset_id}
        >
          {(reference.panels ?? []).length > 0
            ? (reference.panels ?? []).map((p) => t(`references.views.${p}`)).join(", ")
            : reference.asset_id}
        </div>
        {reference.status !== "approved" && reference.status !== "rejected" && (
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="ghost"
              onClick={onApprove}
              disabled={isApproving}
              className="h-6 shrink-0 gap-1 px-2 text-xs font-medium text-success hover:bg-success/10 hover:text-success"
            >
              <CheckCircle2 className="size-3" aria-hidden="true" />
              {t("references.approveAction")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
