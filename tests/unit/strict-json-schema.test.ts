import { describe, expect, it } from "vitest";

import { coachResponseJsonSchema } from "@/server/ai/schemas/coach-response";
import { exerciseMediaAnalysisJsonSchema } from "@/server/ai/schemas/media-analysis";
import {
  planDraftJsonSchema,
  planWeekJsonSchema,
} from "@/server/ai/schemas/plan-draft";
import type { JsonSchemaNode } from "@/server/ai/schemas/strict-json-schema";

/**
 * What the converter guarantees about every schema the gateway is ever sent.
 *
 * The per-schema tests each check their own object nodes; this one checks the
 * rules that are about the converter rather than about any one contract, on all
 * three at once — because the schema that breaks them is the one that adds the
 * first union, and it will not be the one whose test was updated.
 *
 * Strict structured output accepts `anyOf` and nothing else, and it is the
 * whole request that is rejected: one `oneOf` anywhere means the coach, the
 * planner or the media analysis fails with a 400 that names the request.
 *
 * Only the emitted JSON schema is the converter's to change. What each Zod
 * schema accepts and refuses — every proposal variant, a null proposal, a kind
 * nobody defined — is held to its own contract in `coach-response-schema`,
 * `plan-draft-schema` and `media-analysis-schema`.
 */

const SCHEMAS: [string, JsonSchemaNode][] = [
  ["coachResponseJsonSchema", coachResponseJsonSchema],
  ["planDraftJsonSchema", planDraftJsonSchema],
  ["planWeekJsonSchema", planWeekJsonSchema],
  ["exerciseMediaAnalysisJsonSchema", exerciseMediaAnalysisJsonSchema],
];

/** Every object-valued node in an emitted schema, root included. */
function nodes(node: unknown, found: JsonSchemaNode[] = []): JsonSchemaNode[] {
  if (Array.isArray(node)) {
    for (const child of node) nodes(child, found);
    return found;
  }
  if (typeof node !== "object" || node === null) return found;

  const record = node as JsonSchemaNode;
  found.push(record);
  for (const value of Object.values(record)) nodes(value, found);

  return found;
}

describe.each(SCHEMAS)("%s", (_name, schema) => {
  it("names no exclusive alternative anywhere", () => {
    for (const node of nodes(schema)) {
      expect(Object.keys(node)).not.toContain("oneOf");
    }
  });

  it("keeps every alternative list flat", () => {
    for (const node of nodes(schema)) {
      const alternatives = node["anyOf"];
      if (!Array.isArray(alternatives)) continue;

      for (const alternative of alternatives) {
        expect(alternative).not.toHaveProperty("anyOf");
      }
    }
  });

  it("closes every object node and requires every property it names", () => {
    const objects = nodes(schema).filter((node) => node["type"] === "object");

    // The envelope and at least two nested shapes: a walk that found only the
    // root would pass the assertions below without proving anything.
    expect(objects.length).toBeGreaterThanOrEqual(3);

    for (const node of objects) {
      expect(node["additionalProperties"]).toBe(false);
      expect(node["required"]).toEqual(
        Object.keys((node["properties"] ?? {}) as JsonSchemaNode),
      );
    }
  });
});

describe("coachResponseJsonSchema.proposal", () => {
  it("offers every proposal variant and null as one flat list", () => {
    const properties = coachResponseJsonSchema["properties"] as JsonSchemaNode;
    const proposal = properties["proposal"] as JsonSchemaNode;
    const alternatives = proposal["anyOf"] as JsonSchemaNode[];

    // Nullability is the last alternative, not a wrapper around the other
    // variants: `z.discriminatedUnion(...).nullable()` is what produced the
    // nested `oneOf` the provider refused.
    expect(alternatives).toHaveLength(12);

    const kinds = alternatives
      .filter((alternative) => alternative["type"] === "object")
      .map((alternative) => {
        const variant = alternative["properties"] as JsonSchemaNode;
        return (variant["kind"] as JsonSchemaNode)["const"];
      });

    expect(kinds).toEqual([
      "rest_today",
      "reset_plan",
      "end_plan",
      "extend_plan",
      "rewrite_days",
      "apply_target_option",
      "substitute_exercise",
      "swap_days",
      "edit_days",
      "reschedule_days",
      "catch_up_day",
    ]);
    expect(alternatives.at(-1)).toEqual({ type: "null" });
  });

  it("writes the day edits as one flat, strict list of three shapes", () => {
    const properties = coachResponseJsonSchema["properties"] as JsonSchemaNode;
    const proposal = properties["proposal"] as JsonSchemaNode;
    const variant = (proposal["anyOf"] as JsonSchemaNode[]).find(
      (alternative) =>
        (
          ((alternative["properties"] ?? {}) as JsonSchemaNode)["kind"] as
            JsonSchemaNode | undefined
        )?.["const"] === "edit_days",
    ) as JsonSchemaNode;
    const items = ((variant["properties"] as JsonSchemaNode)["items"] ??
      {}) as JsonSchemaNode;
    const shapes = (items["items"] as JsonSchemaNode)["anyOf"] as JsonSchemaNode[];

    expect(items["maxItems"]).toBe(8);
    expect(
      shapes.map(
        (shape) =>
          (((shape["properties"] as JsonSchemaNode)["mode"] ?? {}) as JsonSchemaNode)[
            "const"
          ],
      ),
    ).toEqual(["coach_targets", "add_exercise", "remove_exercise"]);
    for (const shape of shapes) {
      expect(shape["additionalProperties"]).toBe(false);
      expect(shape["required"]).toEqual(Object.keys(shape["properties"] as object));
    }
  });
});
