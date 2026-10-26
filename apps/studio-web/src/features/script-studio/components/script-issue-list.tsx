import { CircleAlert, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ScriptIssue } from "@/features/script-studio/state";
import { cn } from "@/lib/utils";

interface ScriptIssueListProps {
  issues: readonly ScriptIssue[];
  /** Selects the line in the matching editor; issues without a line are not clickable. */
  onSelectLine?: (line: number) => void;
  className?: string;
}

/** MuseFlow v2 validation issues, errors first, each pointing at its script line and shot. */
export function ScriptIssueList({ issues, onSelectLine, className }: ScriptIssueListProps) {
  const { t } = useTranslation("script-studio");
  const ordered = [...issues].sort(
    (a, b) =>
      Number(a.level !== "error") - Number(b.level !== "error") || (a.line ?? 0) - (b.line ?? 0),
  );
  return (
    <ul
      aria-label={t("v2.issues.listLabel")}
      data-testid="script-issue-list"
      className={cn("max-h-56 space-y-1 overflow-y-auto", className)}
    >
      {ordered.map((issue, index) => {
        const isError = issue.level === "error";
        const Icon = isError ? CircleAlert : TriangleAlert;
        const where = [
          issue.line ? t("v2.issues.line", { line: issue.line }) : null,
          issue.shot ? t("v2.issues.shot", { shot: issue.shot }) : null,
        ]
          .filter(Boolean)
          .join(" · ");
        const body = (
          <>
            <Icon
              className={cn(
                "mt-0.5 size-3.5 shrink-0",
                isError ? "text-destructive" : "text-warning",
              )}
              aria-label={isError ? t("v2.issues.error") : t("v2.issues.warning")}
            />
            <span className="min-w-0">
              {where && <span className="font-mono text-muted-foreground">{where} · </span>}
              <span className="text-foreground">{issue.message}</span>{" "}
              <span className="font-mono text-muted-foreground">{issue.code}</span>
            </span>
          </>
        );
        const rowClass = "flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-xs";
        return (
          <li key={`${issue.code}-${issue.line ?? "x"}-${index}`}>
            {issue.line && onSelectLine ? (
              <button
                type="button"
                className={cn(
                  rowClass,
                  "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                )}
                aria-label={t("v2.issues.jump", { line: issue.line, message: issue.message })}
                onClick={() => onSelectLine(issue.line!)}
              >
                {body}
              </button>
            ) : (
              <div className={rowClass}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
