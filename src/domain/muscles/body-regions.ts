/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/lib/muscles.js — MUSCLES, INERT, MUSCLE_NAME, the ALIAS table,
 * the secondary weight, levelsOf and rankOf), licensed AGPL-3.0-or-later; see
 * NOTICE.md.
 *
 * Adapted: openGym aliases the free-text muscle names of its bundled exercise
 * dataset; CycleFit has a real `muscles` table, so the alias table becomes a
 * slug-to-region map over that vocabulary, and the load calculation takes rows
 * from a SQL aggregate rather than reaching into a store.
 *
 * Pure and browser-safe: no Drizzle, no `server-only`. The stats repository
 * hands in rows, the body map renders what comes out, and a test hands in
 * literals.
 */

/**
 * The regions the body map can actually draw, head to toe.
 *
 * This is openGym's list unchanged, because the artwork is openGym's: the
 * geometry in `body-paths.ts` has one path list per name here and nothing else.
 * Any ranked list built from these comes out top-down like a body.
 */
export const BODY_REGIONS = [
  "trapezius",
  "deltoids",
  "chest",
  "upper-back",
  "serratus",
  "biceps",
  "triceps",
  "forearm",
  "abs",
  "obliques",
  "lower-back",
  "gluteal",
  "quadriceps",
  "hamstring",
  "adductors",
  "hip-flexors",
  "calves",
  "tibialis",
] as const;

export type BodyRegion = (typeof BODY_REGIONS)[number];

/** Drawn as the silhouette and never shaded: they carry no training load. */
export const INERT_REGIONS = [
  "head",
  "hair",
  "neck",
  "hands",
  "feet",
  "knees",
  "ankles",
] as const;

/** Display names. The map is a picture; these are what the rows under it say. */
export const REGION_NAMES: Record<BodyRegion, string> = {
  trapezius: "Traps",
  deltoids: "Shoulders",
  chest: "Chest",
  "upper-back": "Upper back",
  serratus: "Serratus",
  biceps: "Biceps",
  triceps: "Triceps",
  forearm: "Forearms",
  abs: "Abs",
  obliques: "Obliques",
  "lower-back": "Lower back",
  gluteal: "Glutes",
  quadriceps: "Quads",
  hamstring: "Hamstrings",
  adductors: "Adductors",
  "hip-flexors": "Hip flexors",
  calves: "Calves",
  tibialis: "Shins",
};

/**
 * Every slug in the `muscles` table, mapped onto a region the map can draw.
 *
 * Written out rather than derived from `muscles.parent_id` or `muscles.region`,
 * because both come from the import workbook's own grouping column and neither
 * is anatomically usable: the table files `erector-spinae` under glutes,
 * `gluteus-maximus` and `soleus` under quadriceps, `teres-major` under forearms
 * and `triceps-brachii` under shoulders (docs/EXERCISE_IMPORT.md, column F).
 * Shading a body from that would put the colour in the wrong place, so the
 * mapping is stated here and the test holds it to the vocabulary in the
 * database rather than to this file.
 *
 * `null` means "real muscle, nothing to draw" — nothing needs it yet, and the
 * type keeps the option open so an undrawable entry can be recorded as a
 * decision instead of falling through as an oversight.
 */
export const MUSCLE_REGIONS: Record<string, BodyRegion | null> = {
  // The sixteen broad groups, which are the only slugs carrying `target`.
  abdominals: "abs",
  abductors: "gluteal",
  adductors: "adductors",
  back: "upper-back",
  biceps: "biceps",
  calves: "calves",
  chest: "chest",
  forearms: "forearm",
  glutes: "gluteal",
  hamstrings: "hamstring",
  "hip-flexors": "hip-flexors",
  quadriceps: "quadriceps",
  shins: "tibialis",
  shoulders: "deltoids",
  trapezius: "trapezius",
  triceps: "triceps",

  // Shoulder girdle. The rotator cuff shades the shoulder it sits behind:
  // there is no separate path for it, and it never trains on its own.
  "anterior-deltoids": "deltoids",
  "lateral-deltoids": "deltoids",
  "medial-deltoids": "deltoids",
  "posterior-deltoids": "deltoids",
  infraspinatus: "deltoids",
  subscapularis: "deltoids",
  supraspinatus: "deltoids",
  "teres-minor": "deltoids",

  // Back and trapezius.
  "latissimus-dorsi": "upper-back",
  rhomboids: "upper-back",
  "teres-major": "upper-back",
  "erector-spinae": "lower-back",
  "levator-scapulae": "trapezius",
  "upper-trapezius": "trapezius",

  // Chest and trunk.
  "pectoralis-major": "chest",
  "serratus-anterior": "serratus",
  "rectus-abdominis": "abs",
  "transverse-abdominis": "abs",
  obliques: "obliques",

  // Arms.
  "biceps-brachii": "biceps",
  brachialis: "biceps",
  brachioradialis: "forearm",
  "triceps-brachii": "triceps",
  anconeus: "triceps",
  "flexor-carpi-radialis": "forearm",

  // Hips and thighs. The tensor fasciae latae abducts the hip, so it shades
  // with the glutes the way `abductors` does.
  "gluteus-maximus": "gluteal",
  "gluteus-medius": "gluteal",
  "gluteus-minimus": "gluteal",
  "tensor-fasciae-latae": "gluteal",
  iliopsoas: "hip-flexors",
  "quadriceps-femoris": "quadriceps",
  "rectus-femoris": "quadriceps",
  // Spelled as the workbook spells it; the muscle is the vastus medialis.
  "vastus-mediais": "quadriceps",
  "biceps-femoris": "hamstring",
  "adductor-magnus": "adductors",

  // Lower legs.
  gastrocnemius: "calves",
  soleus: "calves",
  "tibialis-anterior": "tibialis",
  "tibialis-posterior": "tibialis",
  "extensor-digitorum-longus": "tibialis",
  "extensor-hallucis-longus": "tibialis",
};

/** `exercise_muscles.role`, spelled out so this module needs no schema. */
export type MuscleRole = "target" | "primary" | "secondary" | "tertiary";

/**
 * What each role contributes to a region's load.
 *
 * openGym has two roles and weighs a supporting muscle at 0.4 of a prime mover;
 * that ratio is kept. CycleFit's extra roles fold into it: `target` names the
 * broad group an exercise is filed under and duplicates the `primary` row
 * beneath it almost exactly, so both weigh 1 and the duplication is removed by
 * taking the strongest claim per region (see `loadByRegion`) rather than by
 * summing. `tertiary` is dropped: it is a long tail of incidental stabilisers —
 * the quadriceps are tertiary on forty-five exercises — and counting it at any
 * weight smears every map towards "you trained everything".
 */
export const ROLE_WEIGHTS: Record<MuscleRole, number> = {
  target: 1,
  primary: 1,
  secondary: 0.4,
  tertiary: 0,
};

/** One exercise's muscle claim, as the stats aggregate returns it. */
export type MuscleLoadRow = {
  exerciseId: string;
  exerciseName: string;
  /** Completed sets of this exercise in the window, warm-ups included, counted by the whole-set rule. */
  sets: number;
  muscleSlug: string;
  role: MuscleRole;
};

export type RegionLoad = Partial<Record<BodyRegion, number>>;

/** What one exercise contributed to one region, in effective sets. */
export type RegionContributor = {
  exerciseId: string;
  exerciseName: string;
  sets: number;
};

/**
 * Rows folded onto regions, one entry per exercise.
 *
 * Within one exercise a region takes its strongest claim rather than the sum of
 * them, so a row naming both `back` and `latissimus-dorsi` counts once. The
 * claims of DIFFERENT exercises do add up — that is the whole measurement.
 */
type FoldedExercise = {
  exerciseId: string;
  exerciseName: string;
  sets: number;
  regions: Map<BodyRegion, number>;
};

function foldExercises(rows: readonly MuscleLoadRow[]): FoldedExercise[] {
  const byExercise = new Map<
    string,
    {
      exerciseId: string;
      exerciseName: string;
      sets: number;
      regions: Map<BodyRegion, number>;
    }
  >();

  for (const row of rows) {
    if (!Number.isFinite(row.sets) || row.sets <= 0) continue;
    const region = MUSCLE_REGIONS[row.muscleSlug];
    if (!region) continue;
    const weight = ROLE_WEIGHTS[row.role] ?? 0;
    if (weight <= 0) continue;

    const exercise = byExercise.get(row.exerciseId) ?? {
      exerciseId: row.exerciseId,
      exerciseName: row.exerciseName,
      sets: row.sets,
      regions: new Map<BodyRegion, number>(),
    };
    byExercise.set(row.exerciseId, exercise);
    exercise.regions.set(region, Math.max(exercise.regions.get(region) ?? 0, weight));
  }

  return [...byExercise.values()];
}

/**
 * Training load per region, in effective sets.
 *
 * Sets rather than volume in kilograms, deliberately: 100 kg of leg press
 * against 12 kg of lateral raise says nothing about which muscle worked harder.
 */
export function loadByRegion(rows: readonly MuscleLoadRow[]): RegionLoad {
  const load: RegionLoad = {};
  for (const exercise of foldExercises(rows)) {
    for (const [region, weight] of exercise.regions) {
      load[region] = (load[region] ?? 0) + weight * exercise.sets;
    }
  }
  return load;
}

/**
 * Which exercises put the work into each region, heaviest first.
 *
 * This is what the map is for once a region is tapped: "shoulders are dark" is
 * a picture, "because of these three presses" is an answer.
 */
export function contributorsByRegion(
  rows: readonly MuscleLoadRow[],
): Partial<Record<BodyRegion, RegionContributor[]>> {
  const out: Partial<Record<BodyRegion, RegionContributor[]>> = {};
  for (const exercise of foldExercises(rows)) {
    for (const [region, weight] of exercise.regions) {
      (out[region] ??= []).push({
        exerciseId: exercise.exerciseId,
        exerciseName: exercise.exerciseName,
        sets: weight * exercise.sets,
      });
    }
  }
  for (const list of Object.values(out)) {
    list.sort(
      (a, b) => b.sets - a.sets || a.exerciseName.localeCompare(b.exerciseName),
    );
  }
  return out;
}

/**
 * Shade buckets 0-4 per region, relative to the hardest-worked region in the
 * same window.
 *
 * Relative rather than absolute on purpose: the map answers "is my training
 * balanced", which only means anything as a comparison inside one period. A
 * region with any work at all is at least bucket 1, so "trained a little" never
 * renders as "not trained".
 */
export function levelsOf(load: RegionLoad): Record<BodyRegion, number> {
  const max = Math.max(0, ...BODY_REGIONS.map((region) => load[region] ?? 0));
  const levels = {} as Record<BodyRegion, number>;
  for (const region of BODY_REGIONS) {
    const value = load[region] ?? 0;
    levels[region] =
      value <= 0 || max <= 0
        ? 0
        : Math.max(1, Math.min(4, Math.ceil((value / max) * 4)));
  }
  return levels;
}

/** Regions hardest-worked first; untrained ones after, in body order. */
export function rankRegions(load: RegionLoad): {
  worked: BodyRegion[];
  missed: BodyRegion[];
} {
  const worked = BODY_REGIONS.filter((region) => (load[region] ?? 0) > 0).sort(
    (a, b) => (load[b] ?? 0) - (load[a] ?? 0),
  );
  const missed = BODY_REGIONS.filter((region) => (load[region] ?? 0) <= 0);
  return { worked, missed };
}

/**
 * Both readings of one window, folded once.
 *
 * `loadByRegion` and `contributorsByRegion` each reduce the rows themselves, so
 * a caller that wants both — which the body map does, every request — would run
 * the same reduction twice. They stay separate because each is meaningful
 * alone and each is tested alone.
 */
export function summarizeRegions(rows: readonly MuscleLoadRow[]): {
  load: RegionLoad;
  contributors: Partial<Record<BodyRegion, RegionContributor[]>>;
} {
  const folded = foldExercises(rows);
  const load: RegionLoad = {};
  const contributors: Partial<Record<BodyRegion, RegionContributor[]>> = {};

  for (const exercise of folded) {
    for (const [region, weight] of exercise.regions) {
      load[region] = (load[region] ?? 0) + weight * exercise.sets;
      (contributors[region] ??= []).push({
        exerciseId: exercise.exerciseId,
        exerciseName: exercise.exerciseName,
        sets: weight * exercise.sets,
      });
    }
  }

  for (const list of Object.values(contributors)) {
    list.sort(
      (a, b) => b.sets - a.sets || a.exerciseName.localeCompare(b.exerciseName),
    );
  }

  return { load, contributors };
}
