import { z } from "zod";

import { toKilograms } from "./load-units";

/**
 * The daily check-in form's contract.
 *
 * Separate from `checkinPayload` in `operations.ts` even though the fields
 * overlap, because the two describe different things: that one is the wire
 * shape the server re-validates, and this is what a person types. The form
 * carries a unit choice and lets every field be blank; the operation carries
 * kilograms and omits what was not answered. `toCheckinPayload` is the one
 * place the first becomes the second.
 *
 * Browser-bundled, so no `server-only` and no Drizzle import.
 */

export const MAX_CHECKIN_NOTE_LENGTH = 500;

/** What `numeric(5,2)` can hold, in the kilograms the column stores. */
const MAX_BODYWEIGHT_KG = 999.99;

/**
 * Where a person's weight plausibly sits, per unit: the weigh-in sheet's
 * slider runs over it and onboarding refuses outside it.
 *
 * A different question from `isBodyweightInRange` below, which asks only
 * whether the column can hold the number. The pounds pair is the sheet's own
 * rounded display range rather than a converted copy of the kilograms one
 * (30 kg is 66.1 lb, 250 kg is 551.2 lb).
 */
export const BODYWEIGHT_RANGE = {
  kg: { min: 30, max: 250 },
  lb: { min: 66, max: 550 },
} as const;

/** Whether a typed weight is a weight a person has. */
export function isHumanBodyweight(value: number, unit: "kg" | "lb"): boolean {
  const { min, max } = BODYWEIGHT_RANGE[unit];
  return value >= min && value <= max;
}

/** An unanswered five-point question is null, never zero. */
const optionalScale = z.union([z.int().min(1).max(5), z.null()]).default(null);

export const checkinFormSchema = z.object({
  energy: optionalScale,
  soreness: optionalScale,
  sleepQuality: optionalScale,
  bodyweight: z.union([z.number().positive(), z.null()]).default(null),
  bodyweightUnit: z.enum(["kg", "lb"]).default("kg"),
  notes: z.string().trim().max(MAX_CHECKIN_NOTE_LENGTH).default(""),
});

export type CheckinFormInput = z.input<typeof checkinFormSchema>;
export type CheckinForm = z.infer<typeof checkinFormSchema>;

/**
 * Whether a typed weight survives the trip into the column.
 *
 * Converted first, then bounded once. The column holds kilograms, so that is
 * the only ceiling there is — a per-unit table of limits would be two constants
 * that have to agree, and the pounds one would be the kilograms one rewritten.
 */
export function isBodyweightInRange(value: number, unit: "kg" | "lb"): boolean {
  const kg = toKilograms(value, unit);
  return kg > 0 && kg <= MAX_BODYWEIGHT_KG;
}

/**
 * The form's answers as a `checkin` operation payload.
 *
 * A check-in REPLACES rather than merges (the applier upserts the whole row), so
 * an unanswered question has to be absent here — sending zero would record "not
 * sore at all" for someone who simply did not answer.
 */
export function toCheckinPayload(
  form: CheckinForm,
  date: string,
): {
  date: string;
  energy?: number;
  soreness?: number;
  sleepQuality?: number;
  bodyweightKg?: number;
  notes?: string;
} {
  return {
    date,
    ...(form.energy === null ? {} : { energy: form.energy }),
    ...(form.soreness === null ? {} : { soreness: form.soreness }),
    ...(form.sleepQuality === null ? {} : { sleepQuality: form.sleepQuality }),
    ...(form.bodyweight === null
      ? {}
      : { bodyweightKg: toKilograms(form.bodyweight, form.bodyweightUnit) }),
    ...(form.notes === "" ? {} : { notes: form.notes }),
  };
}
