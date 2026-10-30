import {
  CircleAlert,
  CircleCheck,
  LoaderCircle,
  ScanEye,
  ShieldCheck,
  ShieldQuestion,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useConnections } from "@/entities/connection/api";
import { useStartFirstFrameQc } from "@/features/shot-board/api";
import { isQcInFlight, type ProjectShot } from "@/features/shot-board/state";
import { actionErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

type QcBadge = "pass" | "review" | "checking" | "failed" | "stale" | "outdated" | "unchecked";

const BADGE_STYLE: Record<QcBadge, { icon: LucideIcon; className: string }> = {
  pass: { icon: ShieldCheck, className: "border-success/40 bg-success/10 text-success" },
  review: { icon: CircleAlert, className: "border-warning/40 bg-warning/10 text-warning" },
  checking: { icon: LoaderCircle, className: "border-border text-muted-foreground" },
  failed: {
    icon: CircleAlert,
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
  stale: { icon: ShieldQuestion, className: "border-border text-muted-foreground" },
  outdated: { icon: ShieldQuestion, className: "border-border text-muted-foreground" },
  unchecked: { icon: ShieldQuestion, className: "border-border text-muted-foreground" },
};

function badgeOf(shot: ProjectShot): QcBadge {
  const qc = shot.first_frame_qc;
  if (!qc) return "unchecked";
  if (isQcInFlight(qc)) return "checking";
  if (!qc.current) return "stale";
  // A result of the older, one-word check: its "pass" missed wrong sizes and missing props.
  if (qc.outdated) return "outdated";
  if (qc.state === "failed") return "failed";
  if (qc.state === "done") return qc.verdict === "pass" ? "pass" : "review";
  return "unchecked";
}

interface ShotFrameQcProps {
  projectId: string;
  shot: ProjectShot;
  /** The connection chosen in the generation settings, used when it is a muse2api gateway. */
  preferredConnectionId: string;
  /** Display names of the Story Bible characters, by code. */
  characterNames: ReadonlyMap<string, string>;
  /** Shots whose current first frame has no finished check yet. */
  uncheckedCount: number;
}

/**
 * The shot's first frame checked against the Story Bible by the vision chat model: who is in the
 * frame, whether they match their reference sheet and stand where the framing says, and what to fix.
 */
export function ShotFrameQc({
  projectId,
  shot,
  preferredConnectionId,
  characterNames,
  uncheckedCount,
}: ShotFrameQcProps) {
  const { t } = useTranslation("shot-board");
  const adminToken = useSessionStore((state) => state.adminToken);
  const connections = useConnections();
  const start = useStartFirstFrameQc(projectId);
  if (!shot.first_frame_asset_id) return null;

  const gateways = (connections.data ?? []).filter(
    (c) => c.provider_type === "muse2api" && c.enabled,
  );
  const connection = gateways.find((c) => c.id === preferredConnectionId) ?? gateways[0];
  const qc = shot.first_frame_qc;
  const badge = badgeOf(shot);
  const { icon: BadgeIcon, className: badgeClass } = BADGE_STYLE[badge];
  const checking = badge === "checking" || start.isPending;
  const showResult = qc?.state === "done" && qc.current;
  const characters = qc?.characters ?? [];
  // Issues the server adds name characters by code; show their Story Bible names instead.
  const issues = (qc?.issues ?? []).map((issue) =>
    characters.reduce(
      (text, character) =>
        text.split(character.code).join(characterNames.get(character.code) ?? character.code),
      issue,
    ),
  );

  const check = (shotIds: string[] | null) => {
    if (!connection) return;
    start.mutate({
      connection_id: connection.id,
      model_id: null,
      shot_ids: shotIds,
      only_unchecked: shotIds === null,
    });
  };

  return (
    <section
      data-testid="shot-frame-qc"
      aria-label={t("qc.title")}
      className="mt-3 space-y-2.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-strong)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <ScanEye className="size-3.5" aria-hidden="true" />
          {t("qc.title")}
        </h4>
        <span
          data-testid="shot-frame-qc-badge"
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
            badgeClass,
          )}
        >
          <BadgeIcon
            className={cn("size-3", badge === "checking" && "animate-spin")}
            aria-hidden="true"
          />
          {t(`qc.badge.${badge}`)}
        </span>
      </div>

      {showResult && characters.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={t("qc.charactersLabel")}>
          {characters.map((character) => {
            // null: no identity image was sent, so nothing contradicts the character.
            const ok = character.present && character.matches_reference !== false;
            return (
              <li
                key={character.code}
                title={character.notes || undefined}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
                  ok ? "border-border text-foreground" : "border-warning/40 text-warning",
                )}
              >
                {ok ? (
                  <CircleCheck className="size-3" aria-hidden="true" />
                ) : (
                  <CircleAlert className="size-3" aria-hidden="true" />
                )}
                {characterNames.get(character.code) ?? character.code}
                <span className="text-muted-foreground">
                  · {t(`qc.side.${character.screen_side}`)}
                  {character.facing && character.facing !== "unknown" && (
                    <> · {t(`qc.facing.${character.facing}`)}</>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {showResult && issues.length > 0 && (
        <ul
          className="list-disc space-y-1 pl-4 text-xs text-foreground/90"
          data-testid="shot-frame-qc-issues"
        >
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      {qc?.state === "failed" && qc.current && qc.error && (
        <p className="text-xs text-destructive">{qc.error}</p>
      )}
      {badge === "stale" && <p className="text-xs text-muted-foreground">{t("qc.staleHint")}</p>}
      {badge === "outdated" && (
        <p className="text-xs text-muted-foreground">{t("qc.outdatedHint")}</p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!connection || checking}
          onClick={() => check([shot.id])}
        >
          {checking ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <ScanEye className="size-3.5" aria-hidden="true" />
          )}
          {qc?.state === "done" && qc.current ? t("qc.recheck") : t("qc.check")}
        </Button>
        {uncheckedCount > 1 && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={!connection || start.isPending}
            onClick={() => check(null)}
          >
            {t("qc.checkAll", { count: uncheckedCount })}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {connection ? t("qc.cost") : t("qc.noConnection")}
      </p>
      {start.error && (
        <p role="alert" className="text-xs text-destructive">
          {actionErrorMessage(start.error, adminToken, t("qc.action"))}
        </p>
      )}
    </section>
  );
}
