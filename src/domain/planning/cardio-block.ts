import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlannerProfile,
} from "./contract";
import {
  CARDIO_BLOCK_MINUTES,
  isLegDay,
  MIN_MINUTES_FOR_CARDIO,
  wantsCardio,
} from "./day-kind";
import { estimateDayMinutes } from "./estimate-duration";
import { growthUnits, poolLookup, timedDay, withoutUnit } from "./fill-to-budget";
import { classifyDay, unitToDrop } from "./muscle-coverage";

/**
 * The thirty minutes of cardio a user can ask to end their training days with.
 *
 * The block is the app's, not a planner's: no model and no template slot ever
 * chooses it. Every planner writes the lifting, and this places one steady
 * cardio row after it on each training day. A dedicated leg day gets a
 * low-impact one — an incline walk, a bike, an elliptical — since the legs have
 * just squatted and deadlifted. It runs last, just before the gates, on the
 * first cycle and on every cycle after it, so turning the toggle on or off
 * changes the very next plan.
 *
 * Its row has one exact shape, and that shape is how it is recognised again: a
 * cycle carried into the next has its old cardio rows taken out and placed
 * afresh, and the next-cycle gates let through a row of exactly this shape
 * where they would refuse any other row the review did not ask for.
 */

/** The block's one set, in the seconds a duration target is written in. */
export const CARDIO_BLOCK_SECONDS = CARDIO_BLOCK_MINUTES * 60;

/**
 * Machines first, in the order a gym floor is usually reached for, and the
 * walk or jog last: it needs nothing but the bodyweight every preset includes.
 */
export const CARDIO_EQUIPMENT_PREFERENCE = [
  "treadmill",
  "stationary-bike",
  "rowing-machine",
  "bodyweight",
] as const;

/**
 * The built-in cardio rows (migrations 0025 and 0026), by slug, which the
 * block prefers over any other row on the same machine.
 *
 * The imported catalog has cardio of its own on the same machines, with names
 * such as "Stationary Bike Run", and the pool comes sorted easiest first and
 * then by name, so without this a row nobody chose could open the block ahead
 * of the plain "Stationary Bike" the block was written around. Slugs are
 * unique across the catalog and an import never takes a built-in's, so a slug
 * here can only name the built-in row.
 */
export const BUILT_IN_CARDIO_SLUGS = [
  "treadmill-walk-run",
  "stationary-bike",
  "rowing-machine",
  "brisk-walk-or-easy-jog",
  "incline-treadmill-walk-12-3-30",
  "elliptical",
  "brisk-flat-walk",
  "arm-ergometer",
] as const;

const BUILT_IN = new Set<string>(BUILT_IN_CARDIO_SLUGS);

function isBuiltInCardio(candidate: Pick<PlanCandidate, "slug">): boolean {
  return candidate.slug !== undefined && BUILT_IN.has(candidate.slug);
}

/** The built-in rows first, each group in the order it came. */
function builtInsFirst(candidates: readonly PlanCandidate[]): PlanCandidate[] {
  return [
    ...candidates.filter(isBuiltInCardio),
    ...candidates.filter((candidate) => !isBuiltInCardio(candidate)),
  ];
}

export const CARDIO_BLOCK_EXPLANATION = `${String(CARDIO_BLOCK_MINUTES)} minutes of steady cardio after the lifting.`;

export const LOW_IMPACT_CARDIO_EXPLANATION = `${String(CARDIO_BLOCK_MINUTES)} minutes of low-impact cardio after the leg work.`;

/**
 * Low-impact cardio, in the order a leg day reaches for it: the 12-3-30 incline
 * walk first, as the user asked, then the bike, the elliptical, a flat walk,
 * and the arm ergometer that spares the legs entirely. Read from the name, as
 * the catalog has no column for it; anything that runs, jogs or climbs stairs
 * (a stepmill is a staircase) is never low-impact, whatever else its name says.
 */
const LOW_IMPACT_PREFERENCE = [
  /\b12-3-30\b|\bincline (treadmill )?walk\b/i,
  /\bbike\b|\bcycl(e|ing)\b/i,
  /\belliptical\b|\bcross[- ]trainer\b/i,
  /\bflat walk\b/i,
  /\barm ergometer\b|\bupper body ergometer\b/i,
] as const;

const NOT_LOW_IMPACT =
  /\brun\b|\bjog\b|\bsprint|\bstair|\bstep ?mill\b|\bair bike\b|\bassault\b/i;

export function isLowImpactCardio(candidate: Pick<PlanCandidate, "name" | "modality">) {
  return (
    candidate.modality === "cardio" &&
    !NOT_LOW_IMPACT.test(candidate.name) &&
    LOW_IMPACT_PREFERENCE.some((pattern) => pattern.test(candidate.name))
  );
}

/**
 * The pool a planner chooses lifts from: everything but cardio, which only
 * this block places. A model offered a treadmill would plan it as a lift, and
 * the template would draw it into a carry slot.
 */
export function liftingCandidates(pool: readonly PlanCandidate[]): PlanCandidate[] {
  return pool.filter((candidate) => candidate.modality !== "cardio");
}

/**
 * The cardio exercise the user's equipment allows, the most preferred machine
 * first. On a machine with a built-in row only the built-in rows are
 * considered, so the plain "Stationary Bike" is never passed over for an
 * imported "Stationary Bike Run" just because the bike counts as low-impact.
 * Among them the plain row comes before a low-impact one — the treadmill walk
 * or run before the 12-3-30 — which leg days have to themselves.
 */
export function pickCardioExercise(
  pool: readonly PlanCandidate[],
): PlanCandidate | undefined {
  const cardio = builtInsFirst(
    pool.filter((candidate) => candidate.modality === "cardio"),
  );
  for (const slug of CARDIO_EQUIPMENT_PREFERENCE) {
    const onMachine = cardio.filter((candidate) => candidate.equipmentSlug === slug);
    const builtIn = onMachine.filter(isBuiltInCardio);
    const choices = builtIn.length > 0 ? builtIn : onMachine;
    const found =
      choices.find((candidate) => !isLowImpactCardio(candidate)) ?? choices[0];
    if (found) return found;
  }
  return cardio[0];
}

/**
 * The low-impact cardio the user's equipment allows, in leg-day order: the
 * built-in rows through the whole order first, then any other row.
 *
 * A built-in row is never passed over for an imported one at an earlier step:
 * the catalog's "Cycle Cross Trainer" is on the elliptical and reads as a bike,
 * and would otherwise open an elliptical owner's leg day ahead of the built-in
 * "Elliptical".
 */
export function pickLowImpactCardio(
  pool: readonly PlanCandidate[],
): PlanCandidate | undefined {
  const lowImpact = pool.filter(isLowImpactCardio);
  for (const group of [
    lowImpact.filter(isBuiltInCardio),
    lowImpact.filter((candidate) => !isBuiltInCardio(candidate)),
  ]) {
    for (const pattern of LOW_IMPACT_PREFERENCE) {
      const found = group.find((candidate) => pattern.test(candidate.name));
      if (found) return found;
    }
  }
  return undefined;
}

export function cardioRow(
  candidate: PlanCandidate,
  explanation: string = CARDIO_BLOCK_EXPLANATION,
): PlanDraftExercise {
  return {
    exerciseId: candidate.exerciseId,
    allowedActionId: null,
    sets: 1,
    repMin: null,
    repMax: null,
    targetDurationSeconds: CARDIO_BLOCK_SECONDS,
    targetRir: null,
    targetRpe: null,
    restSeconds: 0,
    groupId: null,
    plannedSets: null,
    // Manual, so the thirty minutes carry into the next cycle as they are
    // rather than growing into a longer session than the user has.
    progressionStrategy: "manual",
    sourceType: "established",
    explanation,
  };
}

/**
 * Whether a row is the app's cardio block: a cardio exercise with exactly the
 * targets `cardioRow` writes. Any changed target makes it the user's own row.
 *
 * The explanation and the review action are not compared: a cycle carried
 * forward rewrites the one and attaches the other — a manual row is held by
 * the review's `keep` — and the row is still the block it was.
 */
export function isCardioBlockRow(
  row: {
    sets: number | null;
    repMin: number | null;
    repMax: number | null;
    targetDurationSeconds: number | null;
    targetRir: number | null;
    targetRpe: number | null;
    restSeconds: number | null;
    groupId?: string | null | undefined;
    plannedSets?: unknown;
    progressionStrategy: string;
    targetLoadKg?: number | null | undefined;
  },
  candidate: Pick<PlanCandidate, "modality"> | undefined,
): boolean {
  return (
    candidate?.modality === "cardio" &&
    row.sets === 1 &&
    row.repMin === null &&
    row.repMax === null &&
    row.targetDurationSeconds === CARDIO_BLOCK_SECONDS &&
    row.targetRir === null &&
    row.targetRpe === null &&
    row.targetLoadKg == null &&
    row.restSeconds === 0 &&
    row.groupId == null &&
    row.plannedSets == null &&
    row.progressionStrategy === "manual"
  );
}

function minutesOf(day: PlanDraftDay, pool: readonly PlanCandidate[]): number {
  return estimateDayMinutes(timedDay(day, pool));
}

/**
 * The block goes last, after every lift and the core circuit, as the prompt
 * tells the planner: the abs come straight after the lifting, then the cardio.
 */
function withCardio(day: PlanDraftDay, row: PlanDraftExercise): PlanDraftDay {
  return { ...day, exercises: [...day.exercises, row] };
}

/**
 * Every day with the app's earlier cardio taken out and, when the profile
 * wants it, placed again after the lifting of each training day — a
 * low-impact one on a dedicated leg day.
 *
 * A day whose earlier block the user swapped to another cardio exercise keeps
 * that exercise, as long as it is still on hand and still suits the day: the
 * bike they chose over the treadmill stays the bike. `previous` is the draft
 * the days came from, before any cardio was taken out of it.
 *
 * A day the block would push past the session loses lifting, a row or a whole
 * group at a time, until it fits, and says so. On a push, pull or leg day an
 * extra for a muscle group another unit covers goes first, and a group's last
 * unit only when nothing else is left; any other day loses its end. The lifting is
 * the part a planner wrote to a guess, the thirty minutes are what the user
 * asked for. A day whose first unit alone leaves no room keeps its lifting and
 * goes without, and says that instead.
 *
 * A day that still has cardio of the user's own — a block they shortened, say —
 * keeps it in place of the block rather than doubling it.
 */
export function applyCardioBlock(
  days: readonly PlanDraftDay[],
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
  previous: readonly PlanDraftDay[] = days,
): { days: PlanDraftDay[]; warnings: string[] } {
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
  const patternOf = (exerciseId: string) => byId.get(exerciseId)?.patternSlug;
  const lookup = poolLookup(pool);
  const isBlock = (row: PlanDraftExercise) =>
    isCardioBlockRow(row, byId.get(row.exerciseId));
  const stripped = days.map((day) => ({
    ...day,
    exercises: day.exercises.filter((row) => !isBlock(row)),
  }));

  if (profile.includeCardio !== true) return { days: stripped, warnings: [] };
  if (!wantsCardio(profile)) {
    return {
      days: stripped,
      warnings: [
        `Cardio was left off: it needs a workout of at least ${String(MIN_MINUTES_FOR_CARDIO)} minutes, and yours is ${String(profile.maxWorkoutMinutes)}.`,
      ],
    };
  }

  const standard = pickCardioExercise(pool);
  const lowImpact = pickLowImpactCardio(pool);
  if (!standard) {
    return {
      days: stripped,
      warnings: ["Cardio was left off: no cardio exercise suits your equipment."],
    };
  }

  const warnings = new Set<string>();
  const placed = stripped.map((day) => {
    if (day.isRest || day.exercises.length === 0) return day;
    if (day.exercises.some((row) => byId.get(row.exerciseId)?.modality === "cardio")) {
      return day;
    }

    const legDay = isLegDay(day.exercises, patternOf);
    const swapped = previous
      .find((earlier) => earlier.dayOffset === day.dayOffset)
      ?.exercises.find(isBlock);
    const kept = swapped ? byId.get(swapped.exerciseId) : undefined;
    const cardio =
      kept && (!legDay || isLowImpactCardio(kept))
        ? kept
        : legDay
          ? lowImpact
          : standard;
    if (!cardio) {
      warnings.add(
        `Cardio was left off ${day.name}: no low-impact cardio suits your equipment.`,
      );
      return day;
    }
    const block = () =>
      cardioRow(
        cardio,
        legDay ? LOW_IMPACT_CARDIO_EXPLANATION : CARDIO_BLOCK_EXPLANATION,
      );

    // What the day was before any trimming, so it does not change shape as the
    // trim takes rows: a push day keeps its triceps while an extra remains.
    const kind = classifyDay(day.exercises, lookup, day.name);
    let lifting = day;
    let candidate = withCardio(lifting, block());
    while (
      minutesOf(candidate, pool) > profile.maxWorkoutMinutes &&
      growthUnits(lifting).length > 1
    ) {
      // A day that was mixed may become plainly one kind as it loses rows.
      const next = unitToDrop(
        lifting,
        growthUnits(lifting),
        kind ?? classifyDay(lifting.exercises, lookup, day.name),
        lookup,
      );
      if (!next) break;
      lifting = withoutUnit(lifting, next);
      candidate = withCardio(lifting, block());
    }

    if (minutesOf(candidate, pool) > profile.maxWorkoutMinutes) {
      warnings.add(`Cardio was left off ${day.name}: its lifting fills the workout.`);
      return day;
    }
    const dropped = day.exercises.length - lifting.exercises.length;
    if (dropped > 0) warnings.add(trimmedWarning(day.name, dropped));
    return candidate;
  });

  return { days: placed, warnings: [...warnings] };
}

function trimmedWarning(dayName: string, dropped: number): string {
  const what = dropped === 1 ? "exercise" : `${String(dropped)} exercises`;
  return `${dayName} drops its last ${what} to make room for the cardio.`;
}
