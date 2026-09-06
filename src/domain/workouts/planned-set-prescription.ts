import { z } from "zod";

// Twenty logical sets fit the existing forty-row operation cap on both sides.
export const MAX_PRESCRIBED_SETS = 20;
export const MANUAL_SET_SEQUENCE_REASON =
  "Individual warm-up or varying set targets use manual progression so one repeated target cannot replace the sequence.";

export const plannedSetSchema = z.strictObject({
  setNumber: z.int().min(1).max(MAX_PRESCRIBED_SETS),
  role: z.enum(["warmup", "working"]),
  reps: z.int().min(0).max(10_000).nullable(),
  durationSeconds: z.int().min(0).max(86_400).nullable(),
  // Eccentric, bottom pause, concentric, top pause. X is an unspecified explosive phase.
  tempo: z
    .string()
    .regex(/^\d\d[\dX]\d$/, "Use four tempo phases, e.g. 3010 or 30X0.")
    .nullable(),
});

export const plannedSetsWireSchema = z.strictObject({
  version: z.literal(1),
  items: z.array(plannedSetSchema).min(1).max(MAX_PRESCRIBED_SETS),
});
export type PlannedSets = z.infer<typeof plannedSetsWireSchema>;
export type PlannedSet = PlannedSets["items"][number];

export const plannedSetsSchema = plannedSetsWireSchema.superRefine((value, ctx) => {
  value.items.forEach((item, index) => {
    if (item.setNumber !== index + 1)
      ctx.addIssue({
        code: "custom",
        path: ["items", index, "setNumber"],
        message: "Set numbers must be ordered without gaps.",
      });
    if ((item.reps === null) === (item.durationSeconds === null))
      ctx.addIssue({
        code: "custom",
        path: ["items", index],
        message: "Give each set reps or seconds, not both.",
      });
    if (item.tempo !== null && item.reps === null)
      ctx.addIssue({
        code: "custom",
        path: ["items", index, "tempo"],
        message: "Tempo requires a rep target.",
      });
  });
});

/** Unknown versions may be cached by a newer client; old readers keep scalar fallback. */
export function readPlannedSets(value: unknown): PlannedSets | null {
  const parsed = plannedSetsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function plannedSetFor(
  value: PlannedSets | null | undefined,
  setNumber: number,
): PlannedSet | null {
  return value?.items.find((item) => item.setNumber === setNumber) ?? null;
}

export function needsManualSetProgression(
  value: PlannedSets | null | undefined,
): boolean {
  if (!value) return false;
  const first = value.items[0];
  return value.items.some(
    (item) =>
      item.role === "warmup" ||
      item.reps !== first?.reps ||
      item.durationSeconds !== first?.durationSeconds ||
      item.tempo !== first?.tempo,
  );
}

export function plannedSetsIssue(exercise: {
  plannedSets?: PlannedSets | null | undefined;
  sets?: number | null | undefined;
  progressionStrategy?: string | undefined;
}): string | null {
  if (!exercise.plannedSets) return null;
  const parsed = plannedSetsSchema.safeParse(exercise.plannedSets);
  if (!parsed.success)
    return parsed.error.issues[0]?.message ?? "Invalid individual set targets.";
  if (exercise.sets !== parsed.data.items.length)
    return "Set count must match the individual set targets.";
  if (
    needsManualSetProgression(parsed.data) &&
    exercise.progressionStrategy !== "manual"
  )
    return MANUAL_SET_SEQUENCE_REASON;
  return null;
}

/** Numeric authority only; recorded zero is a measurement, not an absent value. */
export function resolveSetTarget(
  recorded: number | null,
  progression: number | null,
  planned: number | null,
  previous: number | null,
  fallback: number | null,
): number | null {
  return (
    [recorded, progression, planned, previous, fallback].find(
      (value) => value !== null,
    ) ?? null
  );
}
