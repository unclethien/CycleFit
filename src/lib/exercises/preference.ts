import { z } from "zod";

/**
 * What one user thinks of one exercise, as the library screen states it and the
 * route stores it.
 *
 * Two booleans rather than one three-state field because that is what the
 * screen has: two independent buttons, either of which can be pressed or
 * released. They are mutually exclusive in meaning, though, so the schema
 * refuses a body claiming both and `mergePreferenceFlags` clears the other one
 * whenever a press sets one — an exercise somebody both loves and refuses is
 * not a state any reader could act on.
 *
 * Browser-safe: Zod only, so the route and the screen validate the same body
 * rather than agreeing by hand.
 */

export const exercisePreferenceSchema = z.strictObject({
  exerciseId: z.uuid(),
  favorite: z.boolean(),
  disliked: z.boolean(),
});

export type ExercisePreference = z.infer<typeof exercisePreferenceSchema>;

export const exercisePreferenceResponseSchema = z.strictObject({
  preference: exercisePreferenceSchema,
});

/**
 * A press, not a whole opinion: the field the user touched, and nothing else.
 *
 * Optional fields rather than both required so releasing "Not for me" cannot
 * silently overwrite a favourite the same screen never showed. An empty body is
 * refused because it asks for no change at all, which is a client bug rather
 * than a no-op worth a write.
 */
export const exercisePreferenceUpdateSchema = z
  .strictObject({
    favorite: z.boolean().optional(),
    disliked: z.boolean().optional(),
  })
  .refine((body) => body.favorite !== undefined || body.disliked !== undefined, {
    message: "Say which of favourite or disliked changed.",
  })
  .refine((body) => body.favorite !== true || body.disliked !== true, {
    message: "An exercise cannot be both a favourite and disliked.",
  });

export type ExercisePreferenceUpdate = z.infer<typeof exercisePreferenceUpdateSchema>;

/**
 * The stored flags with this press applied.
 *
 * Setting one flag clears the other, because the two are one answer with three
 * states: marking a disliked exercise as a favourite is the user changing their
 * mind, not asking for both. Releasing a flag leaves the other exactly as it
 * was — "no longer a favourite" says nothing about dislike.
 */
export function mergePreferenceFlags(
  stored: { favorite: boolean; disliked: boolean },
  patch: ExercisePreferenceUpdate,
): { favorite: boolean; disliked: boolean } {
  const favorite =
    patch.favorite ?? (patch.disliked === true ? false : stored.favorite);
  const disliked =
    patch.disliked ?? (patch.favorite === true ? false : stored.disliked);

  return { favorite, disliked };
}
