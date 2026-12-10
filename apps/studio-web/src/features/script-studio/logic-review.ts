import type { LogicIssue } from "@/features/script-studio/api";

export interface ShotLabel {
  code: string;
  title: string;
}

/**
 * The issues as a message for the chat that wrote the script (Gemini): shot codes as in the
 * script, what is wrong and the suggested fix, with the instruction to fix only those.
 */
export function issuesForScriptWriter(
  issues: readonly LogicIssue[],
  shotLabels: ReadonlyMap<string, ShotLabel>,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const lines = issues.map((issue) => {
    const label = shotLabels.get(issue.shot_id);
    const shot = label ? `SHOT ${label.code}` : `#${issue.shot_number}`;
    const fix = issue.fix ? ` ${t("logicReview.copyFix")}: ${issue.fix}` : "";
    return `- ${shot} (${t(`logicReview.category.${issue.category}`)}): ${issue.problem}${fix}`;
  });
  return [t("logicReview.copyIntro"), ...lines].join("\n");
}
