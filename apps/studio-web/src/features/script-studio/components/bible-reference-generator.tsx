import { useTranslation } from "react-i18next";
import { BibleReferenceGenerator as SharedGenerator } from "@/components/shared/bible-reference-generator";

/** The Story Bible editor's "Generate reference image", with its own labels. */
export function BibleReferenceGenerator({
  projectId,
  codeName,
  displayName,
  onGenerated,
}: {
  projectId: string;
  codeName: string;
  displayName: string;
  onGenerated: (assetId: string) => void;
}) {
  const { t } = useTranslation("script-studio");
  return (
    <SharedGenerator
      projectId={projectId}
      codeName={codeName}
      onGenerated={onGenerated}
      labels={{
        button: t("bible.editor.generateReference"),
        confirmTitle: t("bible.editor.generateReferenceTitle", { name: displayName }),
        summary: t("bible.editor.generateReferenceSummary", { name: displayName }),
        action: t("bible.editor.generateReferenceAction"),
      }}
    />
  );
}
