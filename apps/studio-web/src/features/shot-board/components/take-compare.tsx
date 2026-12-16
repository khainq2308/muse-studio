import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  CircleDashed,
  Flag,
  LoaderCircle,
  X,
} from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { StateBadge } from "@/features/shot-board/components/shot-badges";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import {
  FRAME_PREVIEW_MAX_BYTES,
  TAKE_PREVIEW_MAX_BYTES,
  takeLabel,
  type CompareShotTakes,
  type ShotTake,
  type TakeComparison,
} from "@/features/shot-board/takes";
import { useRegisterOpenOverlay } from "@/lib/stores/open-overlay-store";

const SAME_TONE = "border border-success/30 bg-success/10 text-success";
const DIFFERENT_TONE = "border border-warning/30 bg-warning/10 text-warning";

interface TakeCompareProps {
  comparison: CompareShotTakes;
  /** Take whose selection request is in flight, if any. */
  selectingTakeId: string | null;
  canSelect: boolean;
  onSelect: (takeId: string) => void;
  onSwap: () => void;
  onClose: () => void;
  /** The shot's takes by id, for their checks (the comparison itself does not carry them). */
  takes?: ReadonlyMap<string, ShotTake>;
}

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/**
 * Side-by-side A/B review of two takes using the server comparison, each with its quality
 * checklist; keys 1 and 2 pick take A or B.
 */
export function TakeCompare({
  comparison,
  selectingTakeId,
  canSelect,
  onSelect,
  onSwap,
  onClose,
  takes,
}: TakeCompareProps) {
  const { t } = useTranslation("shot-board");
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => headingRef.current?.focus(), []);
  useRegisterOpenOverlay();

  return (
    <section
      aria-labelledby={headingId}
      data-testid="take-compare"
      className="mt-4 space-y-4 rounded-lg border border-primary/40 bg-background/60 p-4"
      onKeyDown={(event) => {
        if (event.defaultPrevented || isTyping(event.target)) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
          return;
        }
        const take =
          event.key === "1" ? comparison.take_a : event.key === "2" ? comparison.take_b : null;
        if (!take || event.metaKey || event.ctrlKey || event.altKey) return;
        event.preventDefault();
        if (canSelect && !take.is_selected) onSelect(take.take_id);
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <h5
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("compare.heading", {
              a: takeLabel(comparison.take_a),
              b: takeLabel(comparison.take_b),
            })}
          </h5>
          <div className="flex flex-wrap gap-2">
            <StateBadge
              tone={comparison.same_prompt_hash ? SAME_TONE : DIFFERENT_TONE}
              testId="compare-same-prompt"
            >
              {comparison.same_prompt_hash ? t("compare.samePrompt") : t("compare.differentPrompt")}
            </StateBadge>
            <StateBadge
              tone={comparison.same_model ? SAME_TONE : DIFFERENT_TONE}
              testId="compare-same-model"
            >
              {comparison.same_model ? t("compare.sameModel") : t("compare.differentModel")}
            </StateBadge>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="self-center text-xs text-muted-foreground">{t("compare.keysHint")}</span>
          <Button type="button" size="sm" variant="outline" onClick={onSwap}>
            <ArrowLeftRight aria-hidden="true" />
            {t("compare.swap")}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            <X aria-hidden="true" />
            {t("compare.close")}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <CompareSide
          side="A"
          take={comparison.take_a}
          checks={takes?.get(comparison.take_a.take_id)}
          isSelecting={selectingTakeId === comparison.take_a.take_id}
          canSelect={canSelect}
          onSelect={() => onSelect(comparison.take_a.take_id)}
        />
        <CompareSide
          side="B"
          take={comparison.take_b}
          checks={takes?.get(comparison.take_b.take_id)}
          isSelecting={selectingTakeId === comparison.take_b.take_id}
          canSelect={canSelect}
          onSelect={() => onSelect(comparison.take_b.take_id)}
        />
      </div>
    </section>
  );
}

interface CompareSideProps {
  side: "A" | "B";
  take: TakeComparison;
  /** The same take from the take list, with its seam and clip checks. */
  checks?: ShotTake;
  isSelecting: boolean;
  canSelect: boolean;
  onSelect: () => void;
}

function CompareSide({ side, take, checks, isSelecting, canSelect, onSelect }: CompareSideProps) {
  const { t } = useTranslation("shot-board");
  const label = takeLabel(take);
  return (
    <article
      aria-label={t("compare.side", { side, label })}
      data-testid={`compare-side-${side}`}
      className="min-w-0 space-y-3 rounded-md border border-border bg-card p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary">
          {side}
        </span>
        <h6 className="font-semibold">{label}</h6>
        {take.is_selected && (
          <StateBadge tone={SAME_TONE} testId="compare-selected">
            <CheckCircle2 className="size-3.5" aria-hidden="true" />
            {t("takes.selected")}
          </StateBadge>
        )}
        {take.continuity_flagged && (
          <StateBadge tone={DIFFERENT_TONE}>
            <Flag className="size-3.5" aria-hidden="true" />
            {t("takes.flagged")}
          </StateBadge>
        )}
      </div>

      <TakeMedia
        assetId={take.asset_id}
        label={t("frames.mediaOf", { label })}
        maxBytes={TAKE_PREVIEW_MAX_BYTES}
        variant="preview"
      />

      <div className="flex flex-wrap gap-3">
        <figure className="space-y-1">
          <TakeMedia
            assetId={take.first_frame_asset_id}
            label={t("frames.firstOf", { label })}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="frame"
            emptyText={t("frames.noFirst")}
          />
          <figcaption className="text-xs text-muted-foreground">{t("frames.first")}</figcaption>
        </figure>
        <figure className="space-y-1">
          <TakeMedia
            assetId={take.last_frame_asset_id}
            label={t("frames.lastOf", { label })}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="frame"
            emptyText={t("frames.noLast")}
          />
          <figcaption className="text-xs text-muted-foreground">{t("frames.last")}</figcaption>
        </figure>
      </div>

      {checks && <QualityChecklist take={checks} />}

      <dl className="grid gap-2 text-sm">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t("takes.model")}</dt>
          <dd className="break-all font-medium">{take.model_id}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t("compare.promptHash")}</dt>
          <dd className="break-all font-mono text-xs">{take.prompt_hash}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t("takes.account")}</dt>
          <dd className="break-all">{take.account_used ?? t("takes.notRecorded")}</dd>
        </div>
        {take.continuity_flagged && (
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">{t("takes.notes")}</dt>
            <dd className="whitespace-pre-wrap break-words">
              {take.director_notes || t("takes.none")}
            </dd>
          </div>
        )}
      </dl>

      <Button
        type="button"
        size="sm"
        onClick={onSelect}
        disabled={take.is_selected || !canSelect}
        aria-label={
          take.is_selected
            ? t("takes.isSelected", { label })
            : t("compare.selectSide", { label, side })
        }
      >
        {isSelecting ? (
          <LoaderCircle className="animate-spin" aria-hidden="true" />
        ) : (
          <CheckCircle2 aria-hidden="true" />
        )}
        {take.is_selected
          ? t("takes.selected")
          : isSelecting
            ? t("compare.selecting")
            : t("compare.select", { label })}
      </Button>
    </article>
  );
}

type CheckTone = "ok" | "warn" | "bad" | "none";

const CHECK_TONE: Record<CheckTone, string> = {
  ok: "text-success",
  warn: "text-warning",
  bad: "text-destructive",
  none: "text-muted-foreground",
};

/**
 * The checks a take has been through, as one list: does it start from its first frame (seam),
 * do the cast keep their look inside the clip (with the times of the issues), and was it
 * flagged for continuity. Checks not run say so; nothing here runs a check.
 */
function QualityChecklist({ take }: { take: ShotTake }) {
  const { t } = useTranslation("shot-board");
  const seam = take.seam_verdict;
  const clip = take.clip_check;
  const rows: { key: string; tone: CheckTone; label: string; detail: string; notes?: string[] }[] =
    [
      {
        key: "seam",
        tone: !seam ? "none" : seam === "match" ? "ok" : seam === "drift" ? "bad" : "warn",
        label: t("takes.seam.label"),
        detail: seam ? t(`takes.seam.${seam}`) : t("takes.seam.unmeasured"),
      },
      {
        key: "clip",
        tone:
          clip?.state === "done" && clip.verdict
            ? clip.verdict === "pass"
              ? "ok"
              : "warn"
            : clip?.state === "failed"
              ? "bad"
              : "none",
        label: t("takes.clip.label"),
        detail: !clip
          ? t("takes.clip.unchecked")
          : clip.state === "done"
            ? clip.verdict
              ? t(`takes.clip.${clip.verdict}`)
              : t("takes.clip.unchecked")
            : clip.state === "failed"
              ? t("takes.clip.failed", { error: clip.error ?? "" })
              : t(`takes.clip.${clip.state}`),
        notes:
          clip?.state === "done"
            ? (clip.samples ?? [])
                .filter((sample) => sample.verdict === "review")
                .flatMap((sample) =>
                  (sample.issues ?? []).map((issue) =>
                    t("compare.issueAt", { time: sample.time.toFixed(1), issue }),
                  ),
                )
            : undefined,
      },
      {
        key: "continuity",
        tone: take.continuity_flagged ? "warn" : "ok",
        label: t("compare.continuityLabel"),
        detail: take.continuity_flagged ? t("takes.flagged") : t("compare.continuityOk"),
      },
    ];
  const measured = rows.filter((row) => row.tone !== "none");
  const passed = measured.filter((row) => row.tone === "ok").length;

  return (
    <section
      aria-label={t("compare.checksLabel")}
      data-testid="compare-checklist"
      className="rounded-xl bg-secondary p-3"
    >
      <p className="mb-2 flex items-center justify-between text-xs font-medium text-muted-foreground">
        {t("compare.checksLabel")}
        <span className={passed === measured.length ? "text-success" : "text-warning"}>
          {t("compare.checksPassed", { passed, total: measured.length })}
        </span>
      </p>
      <ul className="grid gap-1.5 text-sm">
        {rows.map((row) => {
          const Icon =
            row.tone === "ok" ? CheckCircle2 : row.tone === "none" ? CircleDashed : AlertTriangle;
          return (
            <li key={row.key} className="min-w-0">
              <span className="flex items-start gap-2">
                <Icon
                  className={`mt-0.5 size-4 shrink-0 ${CHECK_TONE[row.tone]}`}
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className="text-muted-foreground">{row.label}: </span>
                  <span className={row.tone === "none" ? "text-muted-foreground" : ""}>
                    {row.detail}
                  </span>
                </span>
              </span>
              {row.notes && row.notes.length > 0 && (
                <ul className="mt-1 ml-6 grid gap-0.5 text-xs text-warning">
                  {row.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
