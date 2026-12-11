import { Link } from "@tanstack/react-router";
import {
  Cable,
  CheckCircle2,
  Clapperboard,
  CircleAlert,
  LoaderCircle,
  MessageCircleQuestion,
  OctagonX,
  RefreshCw,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { TakeMedia } from "@/components/shared/take-media";
import { Button } from "@/components/ui/button";
import {
  attentionCount,
  type AttentionItem,
  type AttentionShot,
} from "@/features/workspace-overview/attention";
import { POSTER_MAX_BYTES } from "@/features/workspace-overview/progress";
import { cn } from "@/lib/utils";

/** Items listed before the rest collapse into a link to the Shot stage. */
export const ATTENTION_VISIBLE_LIMIT = 5;

/** A source of the list that failed to load, with its retry. */
export interface AttentionGap {
  source: "shots" | "tasks" | "connections";
  onRetry: () => void;
}

interface AttentionInboxProps {
  projectId: string | null;
  /** What is known to need the user; connection items first. */
  items: AttentionItem[];
  /** Queued or running tasks, shown apart from the items; null while unknown. */
  generating: number | null;
  /** Sources that failed: the list is then incomplete and never claims "nothing to do". */
  gaps: AttentionGap[];
  /** A source is still loading. */
  loading: boolean;
}

const ROW =
  "grid min-h-16 grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/** What needs the user, each row linking to where it is resolved. */
export function AttentionInbox({
  projectId,
  items,
  generating,
  gaps,
  loading,
}: AttentionInboxProps) {
  const { t } = useTranslation("workspace-overview");
  const complete = gaps.length === 0 && !loading;
  const visible = items.slice(0, ATTENTION_VISIBLE_LIMIT);
  const hidden = items.length - visible.length;

  return (
    <section
      aria-labelledby="overview-inbox-heading"
      data-testid="overview-inbox"
      className="glass flex min-w-0 flex-col gap-2 rounded-3xl p-4"
    >
      <div className="flex items-baseline justify-between gap-2 px-1">
        <h2 id="overview-inbox-heading" className="text-lg font-semibold tracking-tight">
          {t("inbox.title")}
        </h2>
        {complete && (
          <span className="font-mono text-xs tracking-widest text-muted-foreground uppercase">
            {t("inbox.count", { count: attentionCount(items) })}
          </span>
        )}
      </div>

      {visible.length > 0 && (
        <ul className="space-y-1">
          {visible.map((item, index) => (
            <li key={`${item.kind}-${index}`}>
              <AttentionRow projectId={projectId} item={item} />
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && projectId && (
        <Link
          to="/projects/$projectId/$module"
          params={{ projectId, module: "shot-board" }}
          className="px-3 py-1 text-sm text-muted-foreground hover:text-foreground hover:underline"
        >
          {t("inbox.more", { count: hidden })}
        </Link>
      )}

      {gaps.map((gap) => (
        <div
          key={gap.source}
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
        >
          <span className="flex items-center gap-2">
            <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden="true" />
            {t(`inbox.gap.${gap.source}`)}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 rounded-full"
            aria-label={t(`inbox.retry.${gap.source}`)}
            onClick={gap.onRetry}
          >
            <RefreshCw aria-hidden="true" />
            {t("common:actions.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
      ))}
      {loading && gaps.length === 0 && (
        <p
          role="status"
          className="flex items-center gap-2 px-1 py-2 text-sm text-muted-foreground"
        >
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          {t("inbox.loading")}
        </p>
      )}
      {complete && items.length === 0 && (
        <p className="flex items-center gap-2 px-1 py-4 text-sm text-muted-foreground">
          <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
          {t("inbox.empty")}
        </p>
      )}

      {projectId && generating !== null && generating > 0 && (
        <Link
          to="/projects/$projectId/$module"
          params={{ projectId, module: "queue-monitor" }}
          className={cn(ROW, "border-t border-border pt-3")}
        >
          <IconWell>
            <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />
          </IconWell>
          <RowText
            title={t("inbox.generating.title", { count: generating })}
            detail={t("inbox.generating.detail")}
          />
          <Dot tone="run" />
        </Link>
      )}
    </section>
  );
}

function AttentionRow({ projectId, item }: { projectId: string | null; item: AttentionItem }) {
  const { t } = useTranslation("workspace-overview");
  switch (item.kind) {
    case "no_connection":
    case "connection_issue":
      return (
        <Link to="/connections" className={ROW}>
          <IconWell tone="bad">
            <Cable className="size-5" aria-hidden="true" />
          </IconWell>
          <RowText
            title={
              item.kind === "no_connection"
                ? t("inbox.noConnection.title")
                : t("inbox.connectionIssue.title", { name: item.connection.name })
            }
            detail={
              item.kind === "no_connection"
                ? t("inbox.noConnection.detail")
                : t(`inbox.connectionIssue.${item.connection.health_state}`)
            }
          />
          <Dot tone="bad" />
        </Link>
      );
    case "more_questions":
      if (!projectId) return null;
      return (
        <Link
          to="/projects/$projectId/$module"
          params={{ projectId, module: "queue-monitor" }}
          className={ROW}
        >
          <IconWell>
            <MessageCircleQuestion className="size-5" aria-hidden="true" />
          </IconWell>
          <RowText
            title={t("inbox.moreQuestions.title", { count: item.count })}
            detail={t("inbox.needsInput.detail")}
          />
          <Dot tone="warn" />
        </Link>
      );
    case "needs_input":
      if (!projectId) return null;
      return (
        <Link
          to="/projects/$projectId/$module"
          params={{ projectId, module: "queue-monitor" }}
          className={ROW}
        >
          <ShotWell
            shot={item.shot}
            fallback={<MessageCircleQuestion className="size-5" aria-hidden="true" />}
          />
          <RowText
            title={
              item.shot
                ? t("inbox.shot", { number: item.shot.sequence_index, title: item.shot.title })
                : t("inbox.needsInput.untitled")
            }
            detail={t("inbox.needsInput.detail")}
          />
          <Dot tone="warn" />
        </Link>
      );
    case "failed":
    case "blocked":
    case "needs_take":
      if (!projectId) return null;
      return (
        <Link
          to="/projects/$projectId/$module"
          params={{ projectId, module: "shot-board" }}
          search={{
            shot: item.shot.id,
            tab:
              item.kind === "blocked" ? (item.reason === "lint" ? "prompt" : "details") : undefined,
          }}
          className={ROW}
        >
          <ShotWell
            shot={item.shot}
            fallback={
              item.kind === "failed" ? (
                <OctagonX className="size-5" aria-hidden="true" />
              ) : item.kind === "blocked" ? (
                <CircleAlert className="size-5" aria-hidden="true" />
              ) : (
                <Clapperboard className="size-5" aria-hidden="true" />
              )
            }
          />
          <RowText
            title={t("inbox.shot", { number: item.shot.sequence_index, title: item.shot.title })}
            detail={
              item.kind === "failed"
                ? t("inbox.failed")
                : item.kind === "blocked"
                  ? t(`inbox.blocked.${item.reason}`)
                  : t("inbox.needsTake")
            }
          />
          <Dot tone={item.kind === "needs_take" ? "warn" : "bad"} />
        </Link>
      );
    case "image_questions":
      if (!projectId) return null;
      return (
        <Link
          to="/projects/$projectId/$module"
          params={{
            projectId,
            module:
              item.target === "shot_first_frame"
                ? "shot-board"
                : item.target === "set"
                  ? "set-design"
                  : "script-studio",
          }}
          search={
            item.target === "shot_first_frame"
              ? { layout: "board" }
              : item.target === "set"
                ? { set: item.set, cam: item.cam }
                : { view: "script" }
          }
          className={ROW}
        >
          <IconWell>
            <MessageCircleQuestion className="size-5 text-warning" aria-hidden="true" />
          </IconWell>
          <RowText
            title={t(`inbox.imageQuestions.${item.target}`, { count: item.count })}
            detail={t("inbox.imageQuestions.detail")}
          />
          <Dot tone="warn" />
        </Link>
      );
    case "needs_takes":
      if (!projectId) return null;
      return (
        <Link
          to="/projects/$projectId/$module"
          params={{ projectId, module: "shot-board" }}
          search={{ layout: "board" }}
          className={ROW}
        >
          <ShotStack shots={item.shots} />
          <RowText
            title={t("inbox.needsTakes.title", { count: item.shots.length })}
            detail={t("inbox.needsTakes.detail")}
          />
          <span className="inline-flex h-8 items-center rounded-full bg-primary px-3 text-xs font-semibold whitespace-nowrap text-primary-foreground">
            {t("inbox.needsTakes.action")}
          </span>
        </Link>
      );
  }
}

/** Up to three shot frames fanned out, so a grouped row still shows what it is about. */
function ShotStack({ shots }: { shots: readonly AttentionShot[] }) {
  const framed = shots.filter((shot) => shotFrame(shot)).slice(0, 3);
  if (framed.length === 0) {
    return (
      <IconWell>
        <Clapperboard className="size-5" aria-hidden="true" />
      </IconWell>
    );
  }
  return (
    <span className="relative block size-14" aria-hidden="true">
      {framed.map((shot, index) => (
        <span
          key={shot.id}
          className="absolute top-0 block h-14 w-10 overflow-hidden rounded-lg bg-[var(--media-well)] ring-2 ring-background"
          style={{ left: `${index * 0.5}rem`, zIndex: framed.length - index }}
        >
          <TakeMedia
            assetId={shotFrame(shot)!}
            label=""
            maxBytes={POSTER_MAX_BYTES}
            variant="cover"
          />
        </span>
      ))}
    </span>
  );
}

/** The selected take's last frame, else the shot's first frame (ADR-020). */
function shotFrame(shot: AttentionShot): string | null {
  return (
    (shot.selected_take_id ? shot.last_frame_asset_id : null) ?? shot.first_frame_asset_id ?? null
  );
}

function RowText({ title, detail }: { title: string; detail: string }) {
  return (
    <span className="min-w-0">
      <span className="block truncate text-sm font-semibold">{title}</span>
      <span className="block truncate text-xs text-muted-foreground">{detail}</span>
    </span>
  );
}

function IconWell({ children, tone }: { children: ReactNode; tone?: "bad" }) {
  return (
    <span
      className={cn(
        "grid size-14 place-items-center rounded-xl bg-secondary",
        tone === "bad" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

function ShotWell({ shot, fallback }: { shot: AttentionShot | undefined; fallback: ReactNode }) {
  const frame = shot ? shotFrame(shot) : null;
  if (!frame) return <IconWell>{fallback}</IconWell>;
  return (
    <span className="relative block size-14 overflow-hidden rounded-xl bg-[var(--media-well)]">
      <TakeMedia assetId={frame} label="" maxBytes={POSTER_MAX_BYTES} variant="cover" />
    </span>
  );
}

function Dot({ tone }: { tone: "bad" | "warn" | "run" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-2 rounded-full",
        tone === "bad" ? "bg-destructive" : tone === "warn" ? "bg-warning" : "bg-selection",
      )}
    />
  );
}
