import { z } from "zod";
import { POLICIES, PRESCRIPTION_KINDS } from "@/domain/progression/policies";

const numericText = (max: number, min = 0) =>
  z
    .string()
    .max(64)
    .regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/)
    .refine(
      (value) =>
        Number.isFinite(Number(value)) && Number(value) >= min && Number(value) <= max,
    )
    .nullable();
export const frozenPreviousPerformanceSchema = z.strictObject({
  exerciseId: z.uuid(),
  sessionId: z.uuid(),
  performedAt: z.iso.datetime({ offset: true }),
  sets: z
    .array(
      z.strictObject({
        setNumber: z.int(),
        side: z.enum(["both", "left", "right"]),
        isWarmup: z.boolean(),
        loadKg: numericText(9999.99),
        addedLoadKg: numericText(9999.99),
        assistedLoadKg: numericText(9999.99),
        bodyweightKg: numericText(999.99),
        reps: z.int().min(0).max(10000).nullable(),
        durationSeconds: z.int().min(0).max(86400).nullable(),
        distanceM: numericText(999999.99),
        speedKmh: numericText(999.99),
        inclinePct: numericText(999.9, -999.9),
        rir: z.int().min(0).max(30).nullable(),
        rpe: numericText(10),
        effortScale: z.enum(["rir", "rpe"]).nullable(),
        entryUnit: z.enum(["lb", "kg"]).nullable(),
      }),
    )
    .max(606),
});
export const frozenPreviousLookupSchema = frozenPreviousPerformanceSchema.superRefine(
  (value, ctx) => {
    for (const [index, row] of value.sets.entries())
      for (const field of [
        "loadKg",
        "addedLoadKg",
        "assistedLoadKg",
        "bodyweightKg",
        "distanceM",
        "speedKmh",
        "inclinePct",
        "rpe",
      ] as const) {
        const raw = row[field];
        if (raw !== null && raw !== String(Number(raw)))
          ctx.addIssue({
            code: "custom",
            path: ["sets", index, field],
            message: "Frozen lookup numbers use canonical decimal text.",
          });
      }
  },
);
const observed = (max: number, min = 0) =>
  z.strictObject({
    observedCount: z.int().min(0),
    min: z.number().min(min).max(max).nullable(),
    max: z.number().min(min).max(max).nullable(),
  });
const previousMeasurementsSchema = z.strictObject({
  loadKg: observed(9999.99),
  addedLoadKg: observed(9999.99),
  assistedLoadKg: observed(9999.99),
  bodyweightKg: observed(999.99),
  reps: observed(10000),
  durationSeconds: observed(86400),
  distanceM: observed(999999.99),
  speedKmh: observed(999.99),
  inclinePct: observed(999.9, -999.9),
  rir: observed(30),
  rpe: observed(10),
});
export const previousPerformanceSummarySchema = z.strictObject({
  version: z.literal(1),
  exerciseId: z.uuid(),
  sessionId: z.uuid(),
  performedAt: z.iso.datetime({ offset: true }),
  totalRows: z.int().min(1),
  workingRows: z.int().min(0),
  sideCounts: z.strictObject({
    both: z.int().min(0),
    left: z.int().min(0),
    right: z.int().min(0),
  }),
  bestWorkingLoadKg: z.number().min(0).max(9999.99).nullable(),
  measurements: previousMeasurementsSchema,
  sideMeasurements: z.strictObject({
    both: previousMeasurementsSchema,
    left: previousMeasurementsSchema,
    right: previousMeasurementsSchema,
  }),
});
export type PreviousPerformanceSummary = z.infer<
  typeof previousPerformanceSummarySchema
>;
export const frozenPrescriptionSchema = z.strictObject({
  policy: z.enum(POLICIES),
  kind: z.enum(PRESCRIPTION_KINDS),
  unit: z.enum(["lb", "kg"]),
  weight: z.number().min(0).max(100000).nullable(),
  reps: z.int().min(0).max(10000).nullable(),
  sets: z.int().min(0).max(100).nullable(),
  seconds: z.int().min(0).max(86400).nullable(),
  why: z
    .tuple([z.string().max(2000)])
    .rest(z.union([z.string().max(2000), z.number().finite()]))
    .refine((value) => value.length <= 17)
    .nullable(),
});

export const targetSourceSchema = z.enum([
  "progression",
  "individual",
  "previous",
  "plan",
  "unknown",
]);
const value = (max: number, min = 0) => z.number().min(min).max(max).nullable();
export const targetValuesSchema = z.strictObject({
  loadKg: value(9999.99),
  addedLoadKg: value(9999.99),
  assistedLoadKg: value(9999.99),
  reps: z.int().min(0).max(10000).nullable(),
  durationSeconds: z.int().min(0).max(86400).nullable(),
  distanceM: value(999999.99),
  speedKmh: value(999.99),
  inclinePct: value(999.9, -999.9),
  rir: z.int().min(0).max(30).nullable(),
  rpe: value(10),
});
export const targetSetSchema = z.strictObject({
  setNumber: z.int().min(1).max(100),
  side: z.enum(["both", "left", "right"]),
  isWarmup: z.boolean(),
  values: targetValuesSchema,
  sources: z.strictObject({
    loadKg: targetSourceSchema,
    addedLoadKg: targetSourceSchema,
    assistedLoadKg: targetSourceSchema,
    reps: targetSourceSchema,
    durationSeconds: targetSourceSchema,
    distanceM: targetSourceSchema,
    speedKmh: targetSourceSchema,
    inclinePct: targetSourceSchema,
    rir: targetSourceSchema,
    rpe: targetSourceSchema,
  }),
});
export const exerciseTargetSnapshotSchema = z
  .strictObject({
    version: z.literal(1),
    exerciseId: z.uuid(),
    plannedExerciseId: z.uuid().nullable(),
    modality: z.string().min(1).max(64).nullable(),
    manual: z.boolean(),
    reason: z.string().max(2000).nullable(),
    previousSessionId: z.uuid().nullable(),
    /** Original display/record evidence, never a second numeric target authority. */
    displayPreviousPerformance: frozenPreviousPerformanceSchema
      .refine(
        (value) =>
          value.sets.length <= 200 &&
          new TextEncoder().encode(JSON.stringify(value)).byteLength <= 32768,
        "Large previous sessions require an explicit aggregate summary.",
      )
      .nullable()
      .optional(),
    displayPreviousSummary: previousPerformanceSummarySchema.optional(),
    previousSetLookup: frozenPreviousLookupSchema.optional(),
    displayPrescription: frozenPrescriptionSchema.nullable().optional(),
    sets: z.array(targetSetSchema).max(40),
  })
  .superRefine((snapshot, ctx) => {
    if (
      snapshot.displayPreviousPerformance &&
      (snapshot.displayPreviousPerformance.sessionId !== snapshot.previousSessionId ||
        snapshot.displayPreviousPerformance.exerciseId !== snapshot.exerciseId)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Previous display evidence must match its original exercise and session.",
      });
    if (
      snapshot.displayPreviousSummary &&
      (snapshot.displayPreviousPerformance != null ||
        !snapshot.previousSetLookup ||
        snapshot.displayPreviousSummary.sessionId !== snapshot.previousSessionId ||
        snapshot.displayPreviousSummary.exerciseId !== snapshot.exerciseId)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Aggregate display requires matching original lookup evidence, not partial display rows.",
      });
    if (
      snapshot.previousSetLookup &&
      (!snapshot.displayPreviousSummary ||
        snapshot.previousSetLookup.sessionId !== snapshot.previousSessionId ||
        snapshot.previousSetLookup.exerciseId !== snapshot.exerciseId)
    )
      ctx.addIssue({
        code: "custom",
        message: "Frozen lookup requires matching aggregate provenance.",
      });
    const seen = new Set<string>();
    for (const [index, set] of snapshot.sets.entries()) {
      const key = `${set.setNumber}:${set.side}`;
      if (seen.has(key))
        ctx.addIssue({
          code: "custom",
          path: ["sets", index],
          message: "Duplicate target set identity.",
        });
      seen.add(key);
      for (const field of Object.keys(set.values) as (keyof typeof set.values)[]) {
        if ((set.values[field] === null) !== (set.sources[field] === "unknown"))
          ctx.addIssue({
            code: "custom",
            path: ["sets", index, "sources", field],
            message: "Unknown values require unknown provenance.",
          });
      }
    }
  });
export type ExerciseTargetSnapshot = z.infer<typeof exerciseTargetSnapshotSchema>;
export type TargetSet = ExerciseTargetSnapshot["sets"][number];
export type TargetValues = TargetSet["values"];
export type TargetSource = z.infer<typeof targetSourceSchema>;
export function readExerciseTargetSnapshot(
  input: unknown,
): ExerciseTargetSnapshot | null {
  const parsed = exerciseTargetSnapshotSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}
