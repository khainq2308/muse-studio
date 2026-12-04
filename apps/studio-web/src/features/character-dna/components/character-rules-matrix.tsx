import { AlertCircle, Check, Search, Trash2 } from "lucide-react";
import type { TFunction } from "i18next";
import type React from "react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { Input } from "@/components/ui/input";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import {
  type CharacterDnaOut,
  type DnaProfileV2,
  type DnaRule,
  type DnaRuleCategory,
  useApproveCharacterRules,
  useDeleteCharacterRules,
  useProposeCharacterRules,
} from "@/features/character-dna/api";
import { DnaActionError } from "@/features/character-dna/components/dna-action-error";
import { extractDnaProfile, getPathValue } from "@/features/character-dna/dna-utils";
import { cn } from "@/lib/utils";

interface CharacterRulesMatrixProps {
  projectId: string;
  character: StoryBibleEntity;
  dna?: CharacterDnaOut;
  className?: string;
}

const CATEGORIES: readonly DnaRuleCategory[] = [
  "identity",
  "proportion",
  "hair",
  "outfit",
  "signature_prop",
];

type Translate = TFunction<"character-dna">;

/** What the rule expects, from its typed predicate (`Rule.expected`, spec 9.1). */
function describeExpected(rule: DnaRule, profile: DnaProfileV2 | undefined, t: Translate): string {
  const exp = rule.expected;
  switch (exp.type) {
    case "attribute_equals": {
      const accept = (exp.accept ?? []).map((group) => group.join(" / ")).join(" + ");
      const reject = (exp.reject ?? []).join(", ");
      if (accept || reject) {
        return [
          accept ? t("rules.expected.accept", { words: accept }) : null,
          reject ? t("rules.expected.reject", { words: reject }) : null,
        ]
          .filter(Boolean)
          .join(" • ");
      }
      // A text comparison: the approved value itself is what the check reads.
      const value = getPathValue(profile, exp.path);
      return value === null || value === undefined || value === ""
        ? exp.path
        : Array.isArray(value)
          ? value.join(", ")
          : String(value);
    }
    case "prop_at":
      return t("rules.expected.propAt", {
        prop: exp.prop_id,
        part: t(`anchor.part.${exp.body_part}`),
        side: t(`anchor.side.${exp.side}`),
      });
    case "prop_absent":
      return t("rules.expected.propAbsent", { prop: exp.prop_id, region: exp.region });
    case "proportion":
      return t("rules.expected.proportion", {
        name: exp.relative_to,
        ratio: exp.ratio,
        tolerance: exp.tolerance ?? 0.1,
      });
  }
}

export function CharacterRulesMatrix({
  projectId,
  character,
  dna,
  className,
}: CharacterRulesMatrixProps) {
  const { t } = useTranslation("character-dna");
  const codeName = character.code_name;

  const proposeMutation = useProposeCharacterRules(projectId, codeName);
  const approveMutation = useApproveCharacterRules(projectId, codeName);
  const deleteMutation = useDeleteCharacterRules(projectId, codeName);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<"all" | DnaRuleCategory>("all");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const profile = useMemo(() => extractDnaProfile(character, dna), [character, dna]);
  const rules = useMemo(() => profile?.rules ?? [], [profile?.rules]);

  const rows = useMemo(
    () =>
      rules.map((rule) => ({
        rule,
        target: rule.source_paths.join(", "),
        constraint: describeExpected(rule, profile, t),
      })),
    [rules, profile, t],
  );

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter(
      ({ rule, target, constraint }) =>
        (selectedCategory === "all" || rule.category === selectedCategory) &&
        (!q ||
          rule.rule_id.toLowerCase().includes(q) ||
          target.toLowerCase().includes(q) ||
          constraint.toLowerCase().includes(q)),
    );
  }, [rows, searchQuery, selectedCategory]);

  const proposedIds = rules.filter((r) => r.status === "proposed").map((r) => r.rule_id);
  const actionError = proposeMutation.error ?? approveMutation.error;

  return (
    <div
      data-testid="character-rules-matrix"
      className={cn("flex h-full flex-col bg-card", className)}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5 text-xs">
        <span className="leading-snug text-muted-foreground">{t("rules.subtitle")}</span>
        <button
          type="button"
          data-testid="propose-rules-btn"
          onClick={() => proposeMutation.mutate()}
          disabled={proposeMutation.isPending || !profile}
          className="shrink-0 font-medium text-info hover:underline disabled:opacity-50"
        >
          {proposeMutation.isPending ? t("rules.proposing") : t("rules.propose")}
        </button>
      </div>

      {actionError && (
        <div className="border-b border-border px-4 py-2">
          <DnaActionError
            error={actionError}
            action={proposeMutation.error ? t("actions.proposeRules") : t("actions.approveRules")}
          />
        </div>
      )}

      {proposedIds.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-b border-warning/25 bg-warning/10 px-4 py-2 text-xs">
          <span className="font-medium text-warning">
            {t("rules.proposedCount", { count: proposedIds.length })}
          </span>
          <button
            type="button"
            data-testid="approve-all-rules-btn"
            onClick={() => approveMutation.mutate(proposedIds)}
            disabled={approveMutation.isPending}
            className="rounded-md border border-warning/30 bg-warning/20 px-2.5 py-1 font-semibold text-warning transition-colors hover:bg-warning/30"
          >
            {approveMutation.isPending
              ? t("rules.approving")
              : t("rules.approveAll", { count: proposedIds.length })}
          </button>
        </div>
      )}

      {rules.length > 3 && (
        <div className="space-y-2 border-b border-border bg-muted/20 p-2.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              aria-label={t("rules.searchPlaceholder")}
              value={searchQuery}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value)}
              placeholder={t("rules.searchPlaceholder")}
              className="h-7 border-border bg-muted/60 pl-7 text-xs"
            />
          </div>
          <div
            role="group"
            aria-label={t("rules.categoryFilter")}
            className="flex flex-wrap items-center gap-1"
          >
            {(["all", ...CATEGORIES] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                aria-pressed={selectedCategory === cat}
                onClick={() => setSelectedCategory(cat)}
                className={cn(
                  "rounded-md px-2 py-0.5 text-xs font-medium transition-colors",
                  selectedCategory === cat
                    ? "bg-primary font-semibold text-primary-foreground shadow-2xs"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                {cat === "all" ? t("rules.filterAll") : t(`rules.category.${cat}`)}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
        {filteredRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
            <AlertCircle className="mb-2 size-6 text-muted-foreground/40" aria-hidden="true" />
            <p className="font-medium text-foreground">{t("rules.empty")}</p>
          </div>
        ) : (
          filteredRows.map(({ rule, target, constraint }) => {
            const isApproved = rule.status === "approved";
            return (
              <div
                key={rule.rule_id}
                data-testid={`rule-row-${rule.rule_id}`}
                className="space-y-1.5 rounded-xl border border-border bg-muted/35 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-mono font-semibold break-all text-foreground">
                      {rule.rule_id}
                    </span>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0 text-xs",
                        isApproved ? "text-success" : "text-warning",
                      )}
                    >
                      {t(`rules.status.${rule.status}`)}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={cn(
                        "rounded border px-1.5 py-0 font-mono text-xs font-semibold",
                        rule.severity === "critical"
                          ? "border-destructive/30 bg-destructive/15 text-destructive"
                          : "border-warning/30 bg-warning/15 text-warning",
                      )}
                    >
                      {t(`rules.severityLabel.${rule.severity}`)}
                    </span>
                    {!isApproved && (
                      <button
                        type="button"
                        onClick={() => approveMutation.mutate([rule.rule_id])}
                        disabled={approveMutation.isPending}
                        className="rounded border border-success/30 bg-success/15 px-1.5 py-0.5 text-xs font-medium text-success hover:bg-success/25"
                        title={t("rules.approveRule")}
                        aria-label={`${t("rules.approveRule")}: ${rule.rule_id}`}
                      >
                        <Check className="size-3" aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        deleteMutation.reset();
                        setPendingDelete(rule.rule_id);
                      }}
                      disabled={deleteMutation.isPending}
                      className="p-1 text-muted-foreground transition-colors hover:text-destructive"
                      title={t("rules.delete")}
                      aria-label={`${t("rules.delete")}: ${rule.rule_id}`}
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <p className="leading-relaxed text-foreground/85">{constraint}</p>

                {target && (
                  <div className="pt-0.5 font-mono text-xs text-muted-foreground">
                    {t("rules.target")}: {target}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {pendingDelete && (
        <ConfirmActionDialog
          title={t("rules.deleteConfirmTitle", { id: pendingDelete })}
          confirmLabel={t("rules.delete")}
          destructive
          isSubmitting={deleteMutation.isPending}
          error={
            deleteMutation.error ? (
              <DnaActionError error={deleteMutation.error} action={t("actions.deleteRule")} />
            ) : undefined
          }
          onConfirm={() =>
            deleteMutation.mutate([pendingDelete], { onSuccess: () => setPendingDelete(null) })
          }
          onCancel={() => setPendingDelete(null)}
        >
          <p className="text-sm text-muted-foreground">{t("rules.deleteConfirmBody")}</p>
        </ConfirmActionDialog>
      )}
    </div>
  );
}
