import { z } from "zod";

/**
 * What a person answers when they end a workout.
 *
 * Separate from `finishSessionPayload` in `operations.ts` for the reason
 * `checkin-form.ts` is separate from `checkinPayload`: that one is the wire shape
 * the server re-validates, and this is what a form holds. A form lets every field
 * be blank and carries `""` for an untouched text box; the operation carries an
 * instant and omits what was not answered. `toFinishPayload` is the one place the
 * first becomes the second.
 *
 * Browser-bundled, so no `server-only` and no Drizzle import.
 */

/** Matches `noteText` in `operations.ts`, which bounds `workout_sessions.notes`. */
export const MAX_SESSION_NOTE_LENGTH = 2000;

/** An unanswered five-point question is null, never zero. */
const optionalScale = z.union([z.int().min(1).max(5), z.null()]).default(null);

export const finishFormSchema = z.object({
  energy: optionalScale,
  soreness: optionalScale,
  notes: z.string().trim().max(MAX_SESSION_NOTE_LENGTH).default(""),
});

export type FinishFormInput = z.input<typeof finishFormSchema>;
export type FinishForm = z.infer<typeof finishFormSchema>;

/**
 * The form's answers as a `finish_session` payload.
 *
 * Every optional field is OMITTED when unanswered rather than sent as null, and
 * here that is data preservation rather than tidiness. `finishSession` passes
 * `notes`, `energy` and `soreness` through `stripUndefined`, so Drizzle leaves
 * an absent column alone — and `start_session` may already have recorded an
 * energy and a soreness at the top of the workout. Sending null for a question
 * skipped at the end would erase the answer given at the start.
 *
 * The same rule, one layer up, is why the projection cannot mirror this with
 * `?? null`; see `applyFlagPain` for the case that made it a decision.
 */
export function toFinishPayload(
  form: FinishForm,
  completedAt: string,
): {
  completedAt: string;
  energy?: number;
  soreness?: number;
  notes?: string;
} {
  return {
    completedAt,
    ...(form.energy === null ? {} : { energy: form.energy }),
    ...(form.soreness === null ? {} : { soreness: form.soreness }),
    ...(form.notes === "" ? {} : { notes: form.notes }),
  };
}
