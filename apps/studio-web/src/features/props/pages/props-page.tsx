import { Link } from "@tanstack/react-router";
import { AlertTriangle, Box, Check, Pencil } from "lucide-react";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { BibleReferenceGenerator } from "@/components/shared/bible-reference-generator";
import { QueryState } from "@/components/shared/query-state";
import { TakeMedia } from "@/components/shared/take-media";
import { useProjectShots } from "@/entities/shot/api";
import { useStoryBible, type StoryBibleEntity } from "@/entities/story-bible/api";
import { scriptAssetNeeds } from "@/entities/story-bible/needs";
import { authErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";

const IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/**
 * The props stage of Assets: every prop of the Story Bible as a card with its first reference
 * image, how many shots use it and whether generation can keep it consistent (has a reference
 * image), with "Generate reference image" in place. Props the shots name that the Story Bible
 * lacks are listed apart, with a link to the script stage where entries are made.
 */
export default function PropsPage({ projectId }: { projectId: string }) {
  const { t } = useTranslation("props");
  const adminToken = useSessionStore((state) => state.adminToken);
  const bible = useStoryBible(projectId);
  const shots = useProjectShots(projectId);

  const props = useMemo(
    () => (bible.data ?? []).filter((entry) => entry.entry_type === "prop"),
    [bible.data],
  );
  const needs = useMemo(
    () =>
      bible.data && shots.data
        ? scriptAssetNeeds(shots.data, bible.data).filter((need) => need.kind === "prop")
        : [],
    [bible.data, shots.data],
  );
  const shotCounts = useMemo(
    () => new Map(needs.map((need) => [need.code, need.shotCount])),
    [needs],
  );
  const missingEntries = needs.filter((need) => !need.entry);
  const ready = props.filter((entry) => entry.reference_asset_ids.length > 0).length;
  // The generator refreshes the Story Bible itself once the image is attached.
  const onGenerated = useCallback(() => undefined, []);

  return (
    <section aria-labelledby="props-heading" data-testid="props-page" className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">
            {t("summary", { ready, total: props.length })}
          </p>
          <h1 id="props-heading" className="text-3xl font-light tracking-tight">
            {t("title")}
          </h1>
        </div>
        <Link
          to="/projects/$projectId/$module"
          params={{ projectId, module: "script-studio" }}
          search={{ view: "script" }}
          className="inline-flex h-9 items-center gap-2 rounded-xl border border-border px-3 text-sm font-medium hover:bg-accent focus-ring"
        >
          <Pencil className="size-4" aria-hidden="true" />
          {t("editInBible")}
        </Link>
      </div>

      {missingEntries.length > 0 && (
        <p
          role="note"
          data-testid="props-missing-entries"
          className="flex flex-wrap items-center gap-2 rounded-xl bg-warning/10 px-3 py-2 text-sm text-warning"
        >
          <AlertTriangle className="size-4" aria-hidden="true" />
          {t("missingEntries", {
            count: missingEntries.length,
            names: missingEntries.map((need) => need.code).join(", "),
          })}
        </p>
      )}

      <QueryState
        isLoading={bible.isPending}
        isError={bible.isError}
        hasData={Boolean(bible.data)}
        isEmpty={props.length === 0}
        loadingMessage={t("loading")}
        errorMessage={authErrorMessage(bible.error, adminToken, t("resource"))}
        emptyTitle={t("emptyTitle")}
        emptyDescription={t("emptyDescription")}
        onRetry={() => void bible.refetch()}
      >
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-4">
          {props.map((entry) => (
            <PropCard
              key={entry.id}
              projectId={projectId}
              entry={entry}
              shotCount={shotCounts.get(entry.code_name) ?? 0}
              onGenerated={onGenerated}
            />
          ))}
        </ul>
      </QueryState>
    </section>
  );
}

function PropCard({
  projectId,
  entry,
  shotCount,
  onGenerated,
}: {
  projectId: string;
  entry: StoryBibleEntity;
  shotCount: number;
  onGenerated: () => void;
}) {
  const { t } = useTranslation("props");
  const name = entry.display_name || entry.code_name;
  const image = entry.reference_asset_ids[0] ?? null;
  return (
    <li
      data-testid={`prop-card-${entry.code_name}`}
      className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card"
    >
      <div className="relative aspect-[4/3] bg-media-well">
        {image ? (
          <TakeMedia
            assetId={image}
            label={t("imageOf", { name })}
            maxBytes={IMAGE_MAX_BYTES}
            variant="cover"
          />
        ) : (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <Box className="size-6" aria-hidden="true" />
            {t("noImage")}
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-3">
        <div className="min-w-0">
          <h2 className="truncate text-[15px] font-medium tracking-tight" title={name}>
            {name}
          </h2>
          <p className="truncate font-mono text-xs text-muted-foreground">{entry.code_name}</p>
        </div>
        <p
          className={`flex items-center gap-1.5 text-xs ${image ? "text-success" : "text-warning"}`}
        >
          {image ? (
            <Check className="size-3.5" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-3.5" aria-hidden="true" />
          )}
          {image ? t("images", { count: entry.reference_asset_ids.length }) : t("needsImage")}
          <span className="text-muted-foreground">· {t("shots", { count: shotCount })}</span>
        </p>
        <div className="mt-auto">
          <BibleReferenceGenerator
            projectId={projectId}
            codeName={entry.code_name}
            onGenerated={onGenerated}
            labels={{
              button: image ? t("generateAnother") : t("generate"),
              confirmTitle: t("generateTitle", { name }),
              summary: t("generateSummary", { name }),
              action: t("generateAction"),
            }}
          />
        </div>
      </div>
    </li>
  );
}
