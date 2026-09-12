import { z } from "zod";

/**
 * A strict-mode JSON schema for an OpenAI-style `json_schema` response format.
 *
 * `z.toJSONSchema` already marks a `strictObject` closed, but the gateway
 * rejects the whole request over one non-conforming node and the error names
 * the request, not the node. Enforcing it here — and asserting it recursively
 * in a test — turns "the model call 400s" into a failure at module load.
 *
 * Two rules beyond object strictness, both about alternatives:
 *
 * `oneOf` is renamed to `anyOf`, because strict structured output accepts
 * `anyOf` and nothing else. The two differ only in whether more than one
 * variant may match, and a union discriminated by a literal has at most one —
 * so the rename preserves what the schema means as well as what it accepts.
 *
 * A nested alternative list is spliced into its parent's. A nullable
 * discriminated union is exactly the shape Zod emits as an `anyOf` over a
 * `oneOf`, and nesting the variants one level deeper says nothing the flat list
 * does not — while being one more thing a strict validator may object to.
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

  renameAlternatives(record);

  // Depth first, so every alternative below this node is already renamed and
  // flattened by the time this node's own list is spliced — which is what makes
  // one pass enough however deep the nesting goes.
  for (const value of Object.values(record)) enforceStrict(value);

  flattenAlternatives(record);

  if (record["type"] === "object") {
    const properties = (record["properties"] ?? {}) as JsonSchemaNode;
    record["additionalProperties"] = false;
    record["required"] = Object.keys(properties);
  }
}

/** Moves a `oneOf` list onto `anyOf`, keeping any alternatives already there. */
function renameAlternatives(record: JsonSchemaNode): void {
  const exclusive = record["oneOf"];

  if (!Array.isArray(exclusive)) return;

  const existing = record["anyOf"];
  record["anyOf"] = Array.isArray(existing) ? [...existing, ...exclusive] : exclusive;
  delete record["oneOf"];
}

/**
 * Splices a bare nested alternative list into the one that contains it.
 *
 * Only a wrapper that carries nothing but its own `anyOf` is unwrapped: an
 * alternative that also constrains or describes itself would lose that on the
 * way out, and a schema that quietly means less is worse than a nested one.
 */
function flattenAlternatives(record: JsonSchemaNode): void {
  const alternatives = record["anyOf"];

  if (!Array.isArray(alternatives)) return;

  record["anyOf"] = alternatives.flatMap((alternative) => {
    if (typeof alternative !== "object" || alternative === null) return [alternative];

    const wrapper = alternative as JsonSchemaNode;
    const keys = Object.keys(wrapper);
    const nested = wrapper["anyOf"];

    return keys.length === 1 && keys[0] === "anyOf" && Array.isArray(nested)
      ? nested
      : [alternative];
  });
}

/** Built once per schema at module load — it is a pure function of the Zod schema. */
export function strictJsonSchemaOf(schema: z.ZodType): JsonSchemaNode {
  const emitted = z.toJSONSchema(schema, { target: "draft-7" }) as JsonSchemaNode;
  enforceStrict(emitted);
  return emitted;
}
