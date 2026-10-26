import { useTranslation } from "react-i18next";
import type { WorkflowTemplate } from "@/features/workflow-canvas/api";
import { WORKFLOW_TEMPLATES } from "@/features/workflow-canvas/workflow-model";
import { cn } from "@/lib/utils";

interface TemplatePickerProps {
  value: WorkflowTemplate;
  onChange: (template: WorkflowTemplate) => void;
  name: string;
}

/** Built-in graph used when creating a workflow (`template` of `POST .../workflows`). */
export function TemplatePicker({ value, onChange, name }: TemplatePickerProps) {
  const { t } = useTranslation("workflow-canvas");
  return (
    <fieldset className="space-y-2 text-left">
      <legend className="text-xs font-medium">{t("create.templateLabel")}</legend>
      {WORKFLOW_TEMPLATES.map((template) => (
        <label
          key={template}
          className={cn(
            "flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-xs",
            value === template ? "border-primary bg-primary/5" : "border-border",
          )}
        >
          <input
            type="radio"
            name={name}
            value={template}
            checked={value === template}
            onChange={() => onChange(template)}
            className="mt-0.5"
          />
          <span>
            <span className="block font-semibold">{t(`create.templates.${template}.name`)}</span>
            <span className="block text-muted-foreground">
              {t(`create.templates.${template}.description`)}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
