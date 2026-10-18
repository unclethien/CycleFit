import { z } from "zod";

import { EXERCISE_MODALITIES } from "./list-params";

/**
 * Create-a-custom-exercise input — one schema for the RHF form and the Route
 * Handler (docs/FRONTEND_DATA_ARCHITECTURE.md §6: "every schema shared with the
 * corresponding server-side Zod validation ... never trust client validation
 * alone").
 *
 * Deliberately free of `server-only` and of any Drizzle import, for the same
 * reason as list-params.ts: this module is bundled into the browser, so a
 * schema that reached for `pgEnum` would drag `drizzle-orm/pg-core` with it.
 * The modality tuple is reused from list-params.ts, which already has a unit
 * test pinning it against the real enum.
 *
 * The field list is deliberately short: name, modality, muscles, equipment, and
 * whether a band or machine assists it.
 * The form exists because the workbook derives only strength, bodyweight and
 * isometric, so without a way to type one in by hand the timed, distance and
 * cardio logging UIs would have no exercise to log.
 */

export const MAX_CUSTOM_EXERCISE_NAME_LENGTH = 120;

/** A handful of links is a description of an exercise; a hundred is a mistake. */
const MAX_TAXONOMY_SELECTIONS = 12;

const slug = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9-]+$/, "must be a lowercase slug");

const slugSet = z
  .array(slug)
  .max(MAX_TAXONOMY_SELECTIONS)
  // Selecting the same chip twice must not produce two link rows: the join
  // tables are keyed on (exercise, target, role) and the insert would violate
  // the primary key rather than being quietly ignored.
  .transform((values) => [...new Set(values)].sort());

/** Assistance takes weight off a movement the body is moving, so only these can have it. */
const ASSISTABLE_MODALITIES: readonly string[] = ["strength", "bodyweight"];

/** Whether an exercise of this modality can be marked assisted. */
export function isAssistableModality(modality: string): boolean {
  return ASSISTABLE_MODALITIES.includes(modality);
}

export const createCustomExerciseSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Name is required.")
      .max(MAX_CUSTOM_EXERCISE_NAME_LENGTH),

    modality: z.enum(EXERCISE_MODALITIES, {
      error: "Pick how this exercise is measured.",
    }),

    /**
     * Muscle slugs, at least one. An exercise with no muscle attached is
     * invisible to every muscle filter in the library and to Phase 3's balance
     * checks, so it would be created and then never found again.
     */
    muscleSlugs: slugSet.pipe(z.array(slug).min(1, "Pick at least one muscle.")),

    /**
     * Equipment may legitimately be empty — a bodyweight exercise needs none, and
     * the catalog's own "Bodyweight" equipment row is a workbook artefact rather
     * than a thing you pick up.
     */
    equipmentSlugs: slugSet,

    /**
     * A band or machine takes weight off the movement, so a set of it records the
     * assistance and never a load (`exercises.assisted`). Optional so a form or an
     * older client that never heard of it creates the plain exercise; refused on a
     * modality the body is not the load of.
     */
    assisted: z.boolean().default(false),
  })
  .refine((value) => !value.assisted || isAssistableModality(value.modality), {
    path: ["assisted"],
    error: "Only a strength or bodyweight exercise can be assisted.",
  });

export type CreateCustomExerciseInput = z.input<typeof createCustomExerciseSchema>;
export type CreateCustomExercise = z.infer<typeof createCustomExerciseSchema>;
