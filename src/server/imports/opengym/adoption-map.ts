import { z } from "zod";

/**
 * The reviewed adoption map (`data/adoption-map.json` beside this file): what
 * becomes of each workbook exercise when the openGym catalog replaces it.
 *
 * Keyed by the workbook row's slug, because that is the one identity a row
 * keeps across databases; ids differ between a restore and production. Each
 * value is one outcome:
 *
 * - `{ openGymId }`: the row adopts that openGym entry. It keeps its id, slug
 *   and history, and its catalog fields and joins are rewritten from the entry.
 *   The importer refuses an adoption that would change the modality, laterality,
 *   assisted flag or load-taking, because session start and History read those
 *   from the live row.
 * - `{ keep: "legacy" }`: the row stays active and unchanged.
 * - `{ keep: "retire" }`: the row may be turned off by a run with
 *   `--retire-workbook`. A row a live plan, a preference, a restriction or a
 *   remembered import name still points at is kept as legacy instead.
 *
 * A workbook row the map does not name is retired by `--retire-workbook` unless
 * something protects it. An optional `note` records the review.
 *
 * Plain-node safe: the import script loads it as raw source.
 */

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const OPENGYM_ID = /^\d{4,5}$/;

const note = z.string().min(1).max(300).optional();

export const adoptionOutcomeSchema = z.union([
  z.strictObject({ openGymId: z.string().regex(OPENGYM_ID), note }),
  z.strictObject({ keep: z.enum(["legacy", "retire"]), note }),
]);

export type AdoptionOutcome = z.infer<typeof adoptionOutcomeSchema>;

export const adoptionMapSchema = z
  .record(z.string().regex(SLUG), adoptionOutcomeSchema)
  .superRefine((map, context) => {
    // One-to-one: two workbook rows adopting one entry would give the entry two
    // catalog rows, and the second would have nothing to say it is a copy.
    const adopters = new Map<string, string>();

    for (const [slug, outcome] of Object.entries(map)) {
      if (!("openGymId" in outcome)) continue;

      const earlier = adopters.get(outcome.openGymId);
      if (earlier !== undefined) {
        context.addIssue({
          code: "custom",
          path: [slug],
          message: `openGym entry ${outcome.openGymId} is already adopted by ${earlier}`,
        });
      } else {
        adopters.set(outcome.openGymId, slug);
      }
    }
  });

export type AdoptionMap = z.infer<typeof adoptionMapSchema>;

/**
 * The `exercise_aliases.source` an adopted row's old workbook name carries.
 *
 * The old name stays searchable and still resolves a remembered or typed name
 * to the row, but it describes the movement the row used to be. Media matching
 * skips it, so a still or animation is never chosen by a name the row no
 * longer has.
 */
export const LEGACY_ALIAS_SOURCE = "legacy";
