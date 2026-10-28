import { describe, expect, it } from "vitest";
import {
  configFormSpec,
  configZodSchema,
  fromFormValues,
  toFormValues,
} from "@/features/workflow-canvas/config-schema";

/** `VideoGenerateConfig.model_json_schema()` plus one unsupported array property. */
const videoSchema = {
  properties: {
    connection_id: { maxLength: 64, minLength: 1, title: "Connection Id", type: "string" },
    model_id: {
      anyOf: [{ maxLength: 128, minLength: 1, type: "string" }, { type: "null" }],
      default: null,
      title: "Model Id",
    },
    only_changed: { default: true, title: "Only Changed", type: "boolean" },
    fps: {
      anyOf: [{ maximum: 60, minimum: 12, type: "integer" }, { type: "null" }],
      default: null,
    },
    default_transition: {
      enum: ["hard_cut", "cross_dissolve"],
      type: "string",
      default: "hard_cut",
    },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["connection_id"],
  type: "object",
};

const messages = {
  required: "required",
  minLength: (min: number) => `min ${min}`,
  maxLength: (max: number) => `max ${max}`,
  pattern: "pattern",
  number: "number",
  integer: "integer",
  minimum: (min: number) => `>= ${min}`,
  maximum: (max: number) => `<= ${max}`,
  enumValue: "enum",
};

describe("config-schema", () => {
  const spec = configFormSpec(videoSchema);

  it("reads scalar fields (nullable via anyOf) and reports unsupported ones", () => {
    expect(
      spec.fields.map((field) => [field.name, field.kind, field.required, field.nullable]),
    ).toEqual([
      ["connection_id", "string", true, false],
      ["model_id", "string", false, true],
      ["only_changed", "boolean", false, false],
      ["fps", "integer", false, true],
      ["default_transition", "enum", false, false],
    ]);
    expect(spec.unsupported).toEqual(["tags"]);
    expect(configFormSpec({ type: "object", additionalProperties: true })).toEqual({
      fields: [],
      unsupported: [],
    });
  });

  it("round-trips values: empty optional fields are omitted, unknown keys are kept", () => {
    const values = toFormValues(spec.fields, { connection_id: "c1", tags: ["x"] });
    expect(values).toEqual({
      connection_id: "c1",
      model_id: "",
      only_changed: true,
      fps: "",
      default_transition: "",
    });
    expect(
      fromFormValues(spec.fields, { ...values, fps: "24" }, { connection_id: "c1", tags: ["x"] }),
    ).toEqual({
      tags: ["x"],
      connection_id: "c1",
      only_changed: true,
      fps: 24,
    });
  });

  it("validates like the JSON schema", () => {
    const schema = configZodSchema(spec.fields, messages);
    const base = {
      connection_id: "c1",
      model_id: "",
      only_changed: true,
      fps: "",
      default_transition: "",
    };
    expect(schema.safeParse(base).success).toBe(true);
    const issues = (value: Record<string, unknown>) =>
      schema.safeParse({ ...base, ...value }).error?.issues.map((issue) => issue.message);
    expect(issues({ connection_id: " " })).toEqual(["required"]);
    expect(issues({ fps: "8" })).toEqual([">= 12"]);
    expect(issues({ fps: "24.5" })).toEqual(["integer"]);
    expect(issues({ fps: "abc" })).toEqual(["number"]);
    expect(issues({ default_transition: "wipe" })).toEqual(["enum"]);
    expect(issues({ connection_id: "x".repeat(65) })).toEqual(["max 64"]);
  });
});
