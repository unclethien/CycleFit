import { z } from "zod";

/**
 * A strict-mode JSON schema for an OpenAI-style `json_schema` response format.
 *
 * `z.toJSONSchema` already marks a `strictObject` closed, but the gateway
 * rejects the whole request over one non-conforming node and the error names
 * the request, not the node. Enforcing it here — and asserting it recursively
 * in a test — turns "the model call 400s" into a failure at module load.
 */

export type JsonSchemaNode = Record<string, unknown>;

/** Walks an emitted JSON schema and makes every object node strict. */
export function enforceStrict(node: unknown): void {
  if (Array.isArray(node)) {
    for (const child of node) enforceStrict(child);
    return;
  }
  if (typeof node !== "object" || node === null) return;

  const record = node as JsonSchemaNode;

  if (record["type"] === "object") {
    const properties = (record["properties"] ?? {}) as JsonSchemaNode;
    record["additionalProperties"] = false;
    record["required"] = Object.keys(properties);
  }

  for (const value of Object.values(record)) enforceStrict(value);
}

/** Built once per schema at module load — it is a pure function of the Zod schema. */
export function strictJsonSchemaOf(schema: z.ZodType): JsonSchemaNode {
  const emitted = z.toJSONSchema(schema, { target: "draft-7" }) as JsonSchemaNode;
  enforceStrict(emitted);
  return emitted;
}
