import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useMemo, useState } from "react";
import { useForm, type Resolver } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useConnections } from "@/entities/connection/api";
import {
  configFormSpec,
  configZodSchema,
  fromFormValues,
  toFormValues,
  type ConfigField,
  type ConfigFormValues,
} from "@/features/workflow-canvas/config-schema";
import type { WorkflowNodeOut } from "@/features/workflow-canvas/graph-edit";
import type { components } from "@/lib/api/schema";

type JsonValue = components["schemas"]["muse_orchestrator__api__workflows__JsonValue"];

const INPUT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive";

interface NodeConfigFormProps {
  node: WorkflowNodeOut;
  /** JSON schema of the node type's config (`config_schema` from the catalog). */
  schema: Record<string, unknown> | undefined;
  disabled: boolean;
  onApply: (config: Record<string, JsonValue>) => void;
}

/**
 * Edits a node's config with a form generated from the catalog's JSON schema. `connection_id`
 * is chosen from the existing connections (read only). Applying writes to the unsaved draft;
 * the backend validates the config again at preflight/run time (422 `invalid_node_config`).
 */
export function NodeConfigForm({ node, schema, disabled, onApply }: NodeConfigFormProps) {
  const { t } = useTranslation("workflow-canvas");
  const spec = useMemo(() => configFormSpec(schema), [schema]);
  const validation = useMemo(
    () =>
      configZodSchema(spec.fields, {
        required: t("config.validation.required"),
        minLength: (min) => t("config.validation.minLength", { min }),
        maxLength: (max) => t("config.validation.maxLength", { max }),
        pattern: t("config.validation.pattern"),
        number: t("config.validation.number"),
        integer: t("config.validation.integer"),
        minimum: (min) => t("config.validation.minimum", { min }),
        maximum: (max) => t("config.validation.maximum", { max }),
        enumValue: t("config.validation.enumValue"),
      }),
    [spec.fields, t],
  );
  const defaults = useMemo(
    () => toFormValues(spec.fields, node.config),
    [node.config, spec.fields],
  );
  const form = useForm<ConfigFormValues>({
    // The schema is built at run time from the catalog, so its inferred type is generic.
    resolver: zodResolver(validation) as unknown as Resolver<ConfigFormValues>,
    defaultValues: defaults,
  });
  const [applied, setApplied] = useState(false);
  // The node's config changed outside the form (applied, discarded or saved): show it.
  const { reset } = form;
  useEffect(() => reset(defaults), [defaults, reset]);

  if (spec.fields.length === 0 && spec.unsupported.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("config.none")}</p>;
  }

  const submit = form.handleSubmit((values) => {
    onApply(fromFormValues(spec.fields, values, node.config));
    setApplied(true);
  });

  return (
    <form
      aria-label={t("config.title")}
      className="space-y-2.5"
      noValidate
      onSubmit={(event) => void submit(event)}
      onChange={() => setApplied(false)}
    >
      {spec.fields.map((field) => (
        <ConfigFieldInput
          key={field.name}
          field={field}
          nodeId={node.node_id}
          form={form}
          disabled={disabled}
        />
      ))}
      {spec.unsupported.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("config.unsupported", { fields: spec.unsupported.join(", ") })}
        </p>
      )}
      {spec.fields.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={disabled}>
            {t("config.apply")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              form.reset(defaults);
              setApplied(false);
            }}
          >
            {t("config.reset")}
          </Button>
          {applied && (
            <span role="status" className="text-xs text-success">
              {t("config.applied")}
            </span>
          )}
        </div>
      )}
    </form>
  );
}

function ConfigFieldInput({
  field,
  nodeId,
  form,
  disabled,
}: {
  field: ConfigField;
  nodeId: string;
  form: ReturnType<typeof useForm<ConfigFormValues>>;
  disabled: boolean;
}) {
  const { t } = useTranslation("workflow-canvas");
  const id = `wf-config-${nodeId}-${field.name}`;
  const errorId = `${id}-error`;
  const error = form.formState.errors[field.name]?.message;
  const label = t(`config.fields.${field.name}`, { defaultValue: field.title });

  if (field.kind === "boolean") {
    return (
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" disabled={disabled} {...form.register(field.name)} />
        <span>{label}</span>
      </label>
    );
  }

  const common = {
    id,
    disabled,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? errorId : undefined,
    className: INPUT_CLASS,
    ...form.register(field.name),
  };

  return (
    <div className="space-y-1 text-xs">
      <label htmlFor={id} className="block font-medium">
        {label}
        {field.required && <span aria-hidden="true"> *</span>}
      </label>
      {field.name === "connection_id" ? (
        <>
          <select {...common}>
            <ConnectionOptions current={String(form.watch(field.name) ?? "")} />
          </select>
          <ConnectionsLoadError />
        </>
      ) : field.kind === "enum" ? (
        <select {...common}>
          <option value="">{t("config.defaultOption")}</option>
          {field.enumValues?.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...common}
          type="text"
          inputMode={field.kind === "string" ? undefined : "decimal"}
          placeholder={
            field.defaultValue !== undefined && field.defaultValue !== null
              ? String(field.defaultValue)
              : undefined
          }
        />
      )}
      {error && (
        <p id={errorId} className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** Connections from the shared entity hook; the workflow only reads them. */
function ConnectionOptions({ current }: { current: string }) {
  const { t } = useTranslation("workflow-canvas");
  const connections = useConnections();
  const list = connections.data ?? [];
  const known = list.some((connection) => connection.id === current);
  return (
    <>
      <option value="">{t("config.connectionPlaceholder")}</option>
      {current && !known && (
        <option value={current}>{t("config.unknownConnection", { id: current })}</option>
      )}
      {list.map((connection) => (
        <option key={connection.id} value={connection.id}>
          {connection.provider_type === "mock"
            ? t("config.connectionMock", { name: connection.name })
            : connection.enabled
              ? t("config.connectionLive", {
                  name: connection.name,
                  provider: connection.provider_type,
                })
              : t("config.connectionDisabled", { name: connection.name })}
        </option>
      ))}
    </>
  );
}

function ConnectionsLoadError() {
  const { t } = useTranslation("workflow-canvas");
  const connections = useConnections();
  return connections.isError ? (
    <p className="text-destructive">{t("config.connectionsError")}</p>
  ) : null;
}
