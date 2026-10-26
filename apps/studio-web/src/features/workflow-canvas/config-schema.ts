import { z } from "zod";
import type { components } from "@/lib/api/schema";

/**
 * Turns the catalog's JSON config schema (Pydantic `model_json_schema()` of each executor's
 * config model) into a small form description. Only flat scalar properties are supported
 * (string, integer, number, boolean, string enum, each optionally nullable); anything else is
 * reported as unsupported and kept unchanged in the node config.
 */
type JsonValue = components["schemas"]["muse_orchestrator__api__workflows__JsonValue"];

export type ConfigFieldKind = "string" | "integer" | "number" | "boolean" | "enum";

export interface ConfigField {
  name: string;
  kind: ConfigFieldKind;
  title: string;
  required: boolean;
  nullable: boolean;
  enumValues?: string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  defaultValue?: JsonValue;
}

export interface ConfigFormSpec {
  fields: ConfigField[];
  /** Properties the form cannot edit (arrays, objects); their values are preserved. */
  unsupported: string[];
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function scalarField(name: string, property: JsonObject, required: boolean): ConfigField | null {
  let nullable = false;
  let variant: JsonObject = property;
  const anyOf = Array.isArray(property.anyOf) ? property.anyOf.map(asObject) : null;
  if (anyOf) {
    const nonNull = anyOf.filter(
      (item): item is JsonObject => item !== null && item.type !== "null",
    );
    nullable = anyOf.some((item) => item?.type === "null");
    if (nonNull.length !== 1) return null;
    variant = nonNull[0]!;
  }
  const base = {
    name,
    title: typeof property.title === "string" ? property.title : name,
    required,
    nullable,
    defaultValue: property.default as JsonValue | undefined,
  };
  if (Array.isArray(variant.enum) && variant.enum.every((item) => typeof item === "string")) {
    return { ...base, kind: "enum", enumValues: variant.enum as string[] };
  }
  switch (variant.type) {
    case "string":
      return {
        ...base,
        kind: "string",
        minLength: asNumber(variant.minLength),
        maxLength: asNumber(variant.maxLength),
        pattern: typeof variant.pattern === "string" ? variant.pattern : undefined,
      };
    case "integer":
    case "number":
      return {
        ...base,
        kind: variant.type,
        minimum: asNumber(variant.minimum),
        maximum: asNumber(variant.maximum),
      };
    case "boolean":
      return { ...base, kind: "boolean" };
    default:
      return null;
  }
}

export function configFormSpec(schema: Record<string, unknown> | undefined): ConfigFormSpec {
  const properties = asObject(schema?.properties);
  if (!properties) return { fields: [], unsupported: [] };
  const required = new Set(
    Array.isArray(schema?.required)
      ? schema.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  const fields: ConfigField[] = [];
  const unsupported: string[] = [];
  for (const [name, raw] of Object.entries(properties)) {
    const property = asObject(raw);
    const field = property ? scalarField(name, property, required.has(name)) : null;
    if (field) fields.push(field);
    else unsupported.push(name);
  }
  return { fields, unsupported };
}

/** Form state: every non-boolean field is edited as text and parsed on submit. */
export type ConfigFormValues = Record<string, string | boolean>;

export function toFormValues(
  fields: readonly ConfigField[],
  config: Record<string, JsonValue> | undefined,
): ConfigFormValues {
  const values: ConfigFormValues = {};
  for (const field of fields) {
    const current = config?.[field.name];
    if (field.kind === "boolean") {
      values[field.name] =
        typeof current === "boolean"
          ? current
          : typeof field.defaultValue === "boolean"
            ? field.defaultValue
            : false;
    } else {
      values[field.name] =
        typeof current === "string" || typeof current === "number" ? String(current) : "";
    }
  }
  return values;
}

/**
 * Config object for the graph: an empty optional field is omitted so the backend default
 * applies; properties the form does not know are carried over from `previous`.
 */
export function fromFormValues(
  fields: readonly ConfigField[],
  values: ConfigFormValues,
  previous: Record<string, JsonValue> | undefined,
): Record<string, JsonValue> {
  const known = new Set(fields.map((field) => field.name));
  const config: Record<string, JsonValue> = Object.fromEntries(
    Object.entries(previous ?? {}).filter(([name]) => !known.has(name)),
  );
  for (const field of fields) {
    const value = values[field.name];
    if (field.kind === "boolean") {
      config[field.name] = value === true;
      continue;
    }
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) continue;
    config[field.name] = field.kind === "integer" || field.kind === "number" ? Number(text) : text;
  }
  return config;
}

export interface ConfigValidationMessages {
  required: string;
  minLength: (min: number) => string;
  maxLength: (max: number) => string;
  pattern: string;
  number: string;
  integer: string;
  minimum: (min: number) => string;
  maximum: (max: number) => string;
  enumValue: string;
}

/** Client-side validation matching the JSON schema; the server validates again at run time. */
export function configZodSchema(
  fields: readonly ConfigField[],
  messages: ConfigValidationMessages,
) {
  const shape: Record<string, z.ZodType<string | boolean>> = {};
  for (const field of fields) {
    if (field.kind === "boolean") {
      shape[field.name] = z.boolean();
      continue;
    }
    shape[field.name] = z.string().superRefine((raw, ctx) => {
      const text = raw.trim();
      if (!text) {
        if (field.required) ctx.addIssue({ code: "custom", message: messages.required });
        return;
      }
      if (field.kind === "enum") {
        if (!field.enumValues?.includes(text)) {
          ctx.addIssue({ code: "custom", message: messages.enumValue });
        }
        return;
      }
      if (field.kind === "string") {
        if (field.minLength !== undefined && text.length < field.minLength) {
          ctx.addIssue({ code: "custom", message: messages.minLength(field.minLength) });
        }
        if (field.maxLength !== undefined && text.length > field.maxLength) {
          ctx.addIssue({ code: "custom", message: messages.maxLength(field.maxLength) });
        }
        if (field.pattern !== undefined && !new RegExp(field.pattern).test(text)) {
          ctx.addIssue({ code: "custom", message: messages.pattern });
        }
        return;
      }
      const parsed = Number(text);
      if (!Number.isFinite(parsed)) {
        ctx.addIssue({ code: "custom", message: messages.number });
        return;
      }
      if (field.kind === "integer" && !Number.isInteger(parsed)) {
        ctx.addIssue({ code: "custom", message: messages.integer });
      }
      if (field.minimum !== undefined && parsed < field.minimum) {
        ctx.addIssue({ code: "custom", message: messages.minimum(field.minimum) });
      }
      if (field.maximum !== undefined && parsed > field.maximum) {
        ctx.addIssue({ code: "custom", message: messages.maximum(field.maximum) });
      }
    });
  }
  return z.object(shape);
}
