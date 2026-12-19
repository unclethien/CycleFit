import { CYCLE_DAY_COUNT, WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";

import {
  PLAN_DRAFT_SCHEMA_VERSION,
  type PlanCandidate,
  type PlanDraftDay,
  type PlanDraftExercise,
  type PlanDraftGroup,
  type PlanDraftPayload,
  type PlannerProfile,
} from "./contract";
import { BAND_EQUIPMENT, equipmentRank } from "./candidate-pool";
import { estimateDayMinutes } from "./estimate-duration";
import {
  benchAngleOf,
  type HingeStyle,
  hingeStyleOf,
  isChestPress,
  isCloseGrip,
  isFussyLift,
  isLateralRaise,
  isRow,
  isShoulderPress,
  isShrug,
  isVerticalPull,
  type KneeStyle,
  kneeStyleOf,
  variationPenalty,
  wordCount,
} from "./exercise-name-traits";
import { applyCardioBlock } from "./cardio-block";
import { cardioReserveMinutes } from "./day-kind";
import {
  budgetCeilingMinutes,
  budgetFloorMinutes,
  fillDaysToBudget,
  timedDay,
} from "./fill-to-budget";
import { layWeekOntoCycle } from "./mirror-week";
import {
  coveredGroups,
  type DayKind,
  GROUP_LABEL,
  groupsMissingFrom,
  KIND_LABEL,
  type MuscleGroup,
  REQUIRED_GROUPS,
} from "./muscle-coverage";
import { planExercise, type SlotKind } from "./prescribe-exercise";
import { profileRestSeconds } from "./rest-preference";
import { bucketFor, type TemplateBucket } from "./pattern-slugs";
import { firstWeekWorkoutOffsets, UnsupportedScheduleError } from "./workout-schedule";

/**
 * The deterministic first cycle.
 *
 * This plan needs no model, network, or key. If the current templates cannot
 * fill an explicit requested frequency, they report an unsupported schedule.
 * The AI path exists to write a better one, and this is what ships when it
 * cannot — a gateway outage, a rate limit, a user who has not opted in. It is
 * also what the fake gateway returns, so the whole onboarding journey is
 * testable end to end without a model in the loop.
 *
 * Everything it emits is valid by construction rather than by luck: it draws
 * only from the candidate pool, prescribes only fields the exercise's modality
 * can record, trims a day until it fits the user's stated budget, and then
 * fills it back toward that budget with sets the gates accept. Its own
 * test asserts `validateFirstCycle` accepts every shape it produces, which is
 * the claim that matters — a template the gates reject is worse than no
 * template, because it fails after the user has already waited.
 *
 * When a bucket is empty it warns and moves on. A user with two dumbbells has
 * no loaded carries available, and the honest answer is a plan that says so
 * rather than one that quietly drops the slot.
 *
 * The day shapes follow how a personal trainer writes a session: the heaviest
 * compound for a muscle first, then the same muscle from another angle, then
 * isolation. A push day is chest, shoulders and triceps (a flat press, an
 * incline press, a shoulder press, a triceps superset, and with time a
 * decline or close-grip press, a fly and a lateral raise); a pull day is back,
 * biceps and traps (a vertical pull, a row, a shrug, a biceps superset, and
 * with time a rack pull and a second pull); a leg day is legs and abs. The two
 * opening lifts are a 15, 12, 10, 10 pyramid and the arm work is a superset.
 * Only a leg day finishes on a core circuit.
 *
 * What a short session loses is decided by those groups, not by the end of the
 * list: the extras go first, then a second lift for a group another lift
 * already works, and a group's only lift goes last, with a warning that names
 * it. `coverageFeasible` says which groups a profile's session can hold, so a
 * gate can refuse a draft for a group the template itself could fit and never
 * for one it could not.
 *
 * Lower-body slots name the lift, not just the pattern, because a squat, a
 * sumo deadlift, a Romanian deadlift and a rack pull are different lifts. A leg
 * day is a sumo (or conventional) deadlift, a squat, a Romanian deadlift, a hip
 * extension, a single-leg superset of a split squat and a lunge or step-up and a
 * core circuit, and it carries no pressing, pulling or arm work.
 */

/**
 * Which kind of lift a slot wants, read from the exercise name: a bench angle
 * for a press, a hinge for a deadlift, a knee lift for a squat.
 */
type Variant =
  | "flat"
  | "incline"
  | "decline-or-close-grip"
  | Exclude<HingeStyle, "other-deadlift" | "other">
  | Exclude<KneeStyle, "other">;

/**
 * One exercise slot: the patterns it prefers, in order, and what it falls back
 * to when none of them is in the pool. `variants` are the kinds of lift it
 * wants, best first, tried before the plain patterns.
 *
 * A slot a muscle group depends on names no `bucket`: the arms bucket would
 * hand a triceps slot a curl, and the push bucket a shoulder slot a bench
 * press, and neither works the group the slot stands for. It names a `shape`
 * instead, the kind of lift its name must read as, and a `fallback` slot for a
 * pool with none.
 */
type Slot = {
  patterns: readonly string[];
  bucket?: Exclude<TemplateBucket, "other">;
  variants?: readonly Variant[];
  /** The lift the slot is for, read from the name; plain ones before fussy ones. */
  shape?: (name: string) => boolean;
  /** With a `shape`, never widen to every lift of the patterns: only to `fallback`. */
  strict?: boolean;
  fallback?: Slot;
};

/**
 * What a block is for. A block that `covers` a group is that group's work on
 * the day; one with an `extra` rank is added after the required work, in rank
 * order, and is the first to go when time is short. A block with neither is
 * expendable from the end, as every block of a full-body or upper/lower day is.
 */
type Placement = { covers?: MuscleGroup; extra?: number };

/**
 * A run of the day, in the order it is trained. When time is short whole blocks
 * go, because half a superset is not a superset.
 */
type Block = Placement &
  (
    | { kind: Extract<SlotKind, "main" | "accessory">; slot: Slot }
    | { kind: "superset" | "circuit"; label: string; slots: readonly Slot[] }
  );

type DayTemplate = { name: string; kind?: DayKind; blocks: readonly Block[] };

const main = (slot: Slot, placement: Placement = {}): Block => ({
  kind: "main",
  slot,
  ...placement,
});
const accessory = (slot: Slot, placement: Placement = {}): Block => ({
  kind: "accessory",
  slot,
  ...placement,
});
const superset = (
  label: string,
  slots: readonly Slot[],
  placement: Placement = {},
): Block => ({
  kind: "superset",
  label,
  slots,
  ...placement,
});

/**
 * The chest presses ask for a press by name at their angle before any lift of
 * the angle, so a dip or a push-up only fills them in a pool without one.
 */
const flatPress: Slot = {
  patterns: ["horizontal-push"],
  bucket: "push",
  variants: ["flat"],
  shape: isChestPress,
};
const inclinePress: Slot = {
  patterns: ["horizontal-push"],
  bucket: "push",
  variants: ["incline"],
  shape: isChestPress,
};
const lowerChestPress: Slot = {
  patterns: ["horizontal-push"],
  bucket: "push",
  variants: ["decline-or-close-grip"],
};
/** A fly is `horizontal-adduction`, which no bucket names, so it is asked for by pattern. */
const fly: Slot = { patterns: ["horizontal-adduction"], bucket: "push" };
/**
 * A lateral raise is `shoulder-abduction`, a pattern shared with pull-aparts,
 * battle-rope claps and plate raises, so the slot asks for the lift by name.
 */
const lateralRaise: Slot = {
  patterns: ["shoulder-abduction"],
  shape: isLateralRaise,
  strict: true,
};
/** Any shoulder work at all, for a pool with no press and no lateral raise by name. */
const anyShoulderWork: Slot = { patterns: ["vertical-push", "shoulder-abduction"] };
/**
 * The day's shoulder work: an overhead or shoulder press, else a lateral raise,
 * else whatever shoulder work the pool has.
 */
const shoulderPress: Slot = {
  patterns: ["vertical-push"],
  shape: isShoulderPress,
  strict: true,
  fallback: { ...lateralRaise, fallback: anyShoulderWork },
};
/** A pulldown or a pull-up by name first, so a pullover never opens a pull day. */
const verticalPull: Slot = {
  patterns: ["vertical-pull"],
  bucket: "pull",
  shape: isVerticalPull,
};
/** A row by name first, so a rear-delt raise filed as a pull never stands in for one. */
const row: Slot = { patterns: ["horizontal-pull"], bucket: "pull", shape: isRow };
const shrug: Slot = {
  patterns: ["scapular-elevation"],
  shape: isShrug,
};
const secondPull: Slot = {
  patterns: ["horizontal-pull", "vertical-pull"],
  bucket: "pull",
};
/** The deadlift a leg day opens on: sumo, as the PT writes it, else conventional. */
const sumoDeadlift: Slot = {
  patterns: ["hip-hinge"],
  bucket: "hinge",
  variants: ["sumo", "conventional"],
};
const conventionalDeadlift: Slot = {
  patterns: ["hip-hinge"],
  bucket: "hinge",
  variants: ["conventional", "sumo"],
};
const rackPull: Slot = {
  patterns: ["hip-hinge"],
  bucket: "hinge",
  variants: ["rack-pull", "conventional"],
};
const romanianDeadlift: Slot = {
  patterns: ["hip-hinge"],
  bucket: "hinge",
  variants: ["romanian"],
};
/**
 * The leg day's hamstring accessory: a hip thrust or bridge, or a leg curl. A
 * squat slot never takes a curl, because `knee-flexion` is in the hinge bucket,
 * not the knee one.
 */
const hipExtension: Slot = {
  patterns: ["hip-extension", "knee-flexion"],
  bucket: "hinge",
};
const squat: Slot = {
  patterns: ["knee-dominant"],
  bucket: "knee",
  variants: ["squat"],
};
const splitSquat: Slot = {
  patterns: ["knee-dominant"],
  bucket: "knee",
  variants: ["split-squat"],
};
const lungeOrStepUp: Slot = {
  patterns: ["knee-dominant"],
  bucket: "knee",
  variants: ["lunge-or-step-up"],
};
const carry: Slot = { patterns: [], bucket: "carry" };
/** The arm slots of a day that is not a split: the arms bucket stands in when the pattern is absent. */
const triceps: Slot = { patterns: ["elbow-extension"], bucket: "arms" };
const biceps: Slot = { patterns: ["elbow-flexion"], bucket: "arms" };
/** The arm slots of a push or pull day: only an extension is triceps work and only a curl is biceps work. */
const tricepsIsolation: Slot = { patterns: ["elbow-extension"] };
const bicepsIsolation: Slot = { patterns: ["elbow-flexion"] };
const core: Slot = { patterns: [], bucket: "core" };

const coreCircuit = (placement: Placement = {}): Block => ({
  kind: "circuit",
  label: "Core",
  slots: [core, core, core],
  ...placement,
});

const FULL_BODY: readonly Block[] = [
  main(squat),
  main(flatPress),
  accessory(romanianDeadlift),
  accessory(row),
  superset("Arms", [triceps, biceps]),
  coreCircuit(),
];
const UPPER: readonly Block[] = [
  main(flatPress),
  main(row),
  accessory(inclinePress),
  accessory(verticalPull),
  superset("Arms", [triceps, biceps]),
  coreCircuit(),
];
const LOWER: readonly Block[] = [
  main(squat),
  main(conventionalDeadlift),
  accessory(splitSquat),
  accessory(romanianDeadlift),
  accessory(carry),
  coreCircuit(),
];
const PUSH_DAY: readonly Block[] = [
  main(flatPress, { covers: "chest" }),
  main(inclinePress, { covers: "chest" }),
  accessory(lowerChestPress, { covers: "chest", extra: 3 }),
  accessory(fly, { covers: "chest", extra: 2 }),
  accessory(shoulderPress, { covers: "shoulders" }),
  accessory(lateralRaise, { covers: "shoulders", extra: 1 }),
  superset("Triceps", [tricepsIsolation, tricepsIsolation], { covers: "triceps" }),
];
const PULL_DAY: readonly Block[] = [
  main(verticalPull, { covers: "back" }),
  main(row, { covers: "back" }),
  accessory(rackPull, { extra: 1 }),
  accessory(secondPull, { covers: "back", extra: 2 }),
  accessory(shrug, { covers: "traps" }),
  superset("Biceps", [bicepsIsolation, bicepsIsolation], { covers: "biceps" }),
];
const LEG_DAY: readonly Block[] = [
  main(sumoDeadlift, { covers: "legs" }),
  main(squat, { covers: "legs" }),
  accessory(romanianDeadlift, { covers: "legs" }),
  accessory(hipExtension, { covers: "legs", extra: 1 }),
  superset("Legs", [splitSquat, lungeOrStepUp], { covers: "legs" }),
  coreCircuit({ covers: "abs" }),
];

const SPLIT_DAYS: Readonly<Record<DayKind, DayTemplate>> = {
  push: { name: "Push", kind: "push", blocks: PUSH_DAY },
  pull: { name: "Pull", kind: "pull", blocks: PULL_DAY },
  legs: { name: "Legs", kind: "legs", blocks: LEG_DAY },
};

/**
 * The week's shape, chosen by the number of scheduled workouts.
 *
 * Two or three days cannot support a split — each muscle would be trained once
 * a week at best — so they get full-body days. Four is the classic upper/lower.
 * Five and up can afford push/pull/legs, repeating from the top.
 */
export function weekShape(workoutCount: number): {
  label: string;
  rotation: readonly DayTemplate[];
} {
  if (workoutCount >= 5) {
    return {
      label: "push, pull, legs",
      rotation: [SPLIT_DAYS.push, SPLIT_DAYS.pull, SPLIT_DAYS.legs],
    };
  }

  if (workoutCount === 4) {
    return {
      label: "upper / lower",
      rotation: [
        { name: "Upper", blocks: UPPER },
        { name: "Lower", blocks: LOWER },
      ],
    };
  }

  return {
    label: "full body",
    rotation: [
      { name: "Full body A", blocks: FULL_BODY },
      { name: "Full body B", blocks: FULL_BODY },
      { name: "Full body C", blocks: FULL_BODY },
    ],
  };
}

function wantsVariant(candidate: PlanCandidate, variant: Variant): boolean {
  switch (variant) {
    case "decline-or-close-grip": {
      // An incline close-grip press is still an upper-chest press, which the
      // day has already had.
      const bench = benchAngleOf(candidate.name);
      return (
        bench === "decline" || (isCloseGrip(candidate.name) && bench !== "incline")
      );
    }
    case "flat":
    case "incline":
      return benchAngleOf(candidate.name) === variant && !isCloseGrip(candidate.name);
    case "sumo":
    case "conventional":
    case "romanian":
    case "rack-pull":
      return hingeStyleOf(candidate.name) === variant;
    case "squat":
    case "split-squat":
    case "lunge-or-step-up":
      return kneeStyleOf(candidate.name) === variant;
  }
}

/**
 * Whether a lift takes a weight. The importer files a bodyweight move that uses
 * a box or a bench as `strength`, so the equipment is read as well.
 */
function isLoaded(candidate: PlanCandidate): boolean {
  return (
    candidate.modality !== "bodyweight" && candidate.equipmentSlug !== "bodyweight"
  );
}

type Width = { key: string; matches: (candidate: PlanCandidate) => boolean };

/**
 * A slot's candidates, narrowest first: its patterns at each variant it names
 * in turn, its patterns read as the lift it wants (plain before fussy), its
 * patterns at any variant, its whole bucket, and then its fallback slot.
 */
function widthsOf(slot: Slot): Width[] {
  const inPatterns = (candidate: PlanCandidate) =>
    slot.patterns.includes(candidate.patternSlug);
  const patternKey = slot.patterns.join("+");
  const widths: Width[] = [];

  if (slot.patterns.length > 0) {
    const shape = slot.shape;
    for (const variant of slot.variants ?? []) {
      if (shape) {
        widths.push({
          key: `${patternKey}@${variant}~plain`,
          matches: (candidate) =>
            inPatterns(candidate) &&
            wantsVariant(candidate, variant) &&
            shape(candidate.name) &&
            !isFussyLift(candidate.name),
        });
      }
      widths.push({
        key: `${patternKey}@${variant}`,
        matches: (candidate) =>
          inPatterns(candidate) && wantsVariant(candidate, variant),
      });
    }

    if (shape) {
      widths.push(
        {
          key: `${patternKey}~plain`,
          matches: (candidate) =>
            inPatterns(candidate) &&
            shape(candidate.name) &&
            !isFussyLift(candidate.name),
        },
        {
          key: `${patternKey}~shaped`,
          matches: (candidate) => inPatterns(candidate) && shape(candidate.name),
        },
      );
    }

    if (!slot.strict) widths.push({ key: patternKey, matches: inPatterns });
  }

  const bucket = slot.bucket;
  if (bucket) {
    widths.push({
      key: `bucket:${bucket}`,
      matches: (candidate) => bucketFor(candidate.patternSlug) === bucket,
    });
  }

  if (slot.fallback) widths.push(...widthsOf(slot.fallback));
  return widths;
}

/**
 * Hands out exercises for slots, a different one each time it is asked.
 *
 * A slot is tried at several widths, so a pool without a decline press still
 * gives the lower-chest slot a press, and one without a sumo deadlift still
 * gives the leg day a hinge, rather than nothing. The cursor is per width and
 * shared across the week, so a three-day full-body week gets three different
 * squats rather than the same one on Monday, Wednesday and Friday. It wraps
 * when a list runs short — repeating is better than an empty slot.
 *
 * Within a width the plain lift comes before a variation, and the shorter name
 * before the longer: the catalog holds "Dumbbell Bench Press" beside "Band
 * Alternate Incline Chest Press with Twist", and the pool's alphabetical order
 * would hand a slot whichever sorts first. A main lift also takes the kit a
 * trainer would write it for first — a bar, dumbbells, a machine, a cable —
 * and every other lift only leaves a band for last, so accessories still
 * spread across the kit on hand.
 *
 * Cardio is never handed out here. It is a block the app places after the
 * lifting, not a lift, and its `locomotion` pattern would otherwise fill a
 * carry slot.
 */
function makePicker(pool: readonly PlanCandidate[]) {
  const liftable = pool.filter((candidate) => candidate.modality !== "cardio");
  const inOrder = (kitRank: (candidate: PlanCandidate) => number) =>
    [...liftable].sort(
      (a, b) =>
        variationPenalty(a.name) - variationPenalty(b.name) ||
        kitRank(a) - kitRank(b) ||
        wordCount(a.name) - wordCount(b.name),
    );
  const forMain = inOrder((candidate) => equipmentRank(candidate.equipmentSlug));
  const forOthers = inOrder((candidate) =>
    BAND_EQUIPMENT.has(candidate.equipmentSlug) ? 1 : 0,
  );
  const cursor = new Map<string, number>();

  const has = (slot: Slot): boolean =>
    liftable.some(
      (candidate) =>
        (slot.bucket !== undefined &&
          bucketFor(candidate.patternSlug) === slot.bucket) ||
        slot.patterns.includes(candidate.patternSlug),
    ) ||
    (slot.fallback !== undefined && has(slot.fallback));

  return {
    has,
    /**
     * The next candidate for the slot that this day has not used yet. A main
     * lift is a loaded pyramid, so at each width it takes a loaded lift before
     * a bodyweight one.
     */
    next: (slot: Slot, usedToday: ReadonlySet<string>, kind: SlotKind) => {
      const ordered = kind === "main" ? forMain : forOthers;
      for (const width of widthsOf(slot)) {
        const passes =
          kind === "main"
            ? [
                {
                  key: `main:${width.key}#loaded`,
                  matches: (candidate: PlanCandidate) =>
                    width.matches(candidate) && isLoaded(candidate),
                },
                { key: `main:${width.key}`, matches: width.matches },
              ]
            : [width];

        for (const pass of passes) {
          const available = ordered.filter(pass.matches);
          const start = cursor.get(pass.key) ?? 0;

          for (let step = 0; step < available.length; step += 1) {
            const index = (start + step) % available.length;
            const candidate = available[index] as PlanCandidate;

            if (!usedToday.has(candidate.exerciseId)) {
              cursor.set(pass.key, (index + 1) % available.length);
              return candidate;
            }
          }
        }
      }

      return null;
    },
  };
}

/** A day as the template builds it: exercises and the groups they belong to. */
type BuiltDay = { exercises: PlanDraftExercise[]; groups: PlanDraftGroup[] };

/** One planned block: its rows, its group when it is a superset or circuit, and what it is for. */
type BuiltBlock = Placement & {
  exercises: PlanDraftExercise[];
  group: PlanDraftGroup | null;
};

/** A day fitted to the session, and the muscle groups it had to give up to fit. */
type TrimmedDay = { day: BuiltDay; droppedGroups: MuscleGroup[] };

const candidateLookup = (pool: readonly PlanCandidate[]) => {
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
  return (exerciseId: string) => byId.get(exerciseId);
};

/**
 * Which of a split day's required groups the template can fit for this profile.
 *
 * It builds the day's required blocks from a fresh picker and fits them to the
 * session, so the answer is what the template itself would write: a gate that
 * refuses a draft for a group in this list can always be satisfied by falling
 * back to the template, and one that never refuses for a group outside it never
 * refuses a plan the template could not have written either. The session, the
 * cardio block, the rest between sets and the experience level all move it,
 * because each changes what a block costs.
 */
export function coverageFeasible(
  kind: DayKind,
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
): MuscleGroup[] {
  const covered = coveredGroups(
    requiredOnlyDay(SPLIT_DAYS[kind], 0, profile, pool).day.exercises,
    candidateLookup(pool),
  );
  return REQUIRED_GROUPS[kind].filter((group) => covered.has(group));
}

/** The day's required blocks only, from a fresh picker, fitted to the session. */
function requiredOnlyDay(
  template: DayTemplate,
  dayOffset: number,
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
): TrimmedDay {
  const blocks = fillDay(
    template,
    dayOffset,
    makePicker(pool),
    profile,
    () => undefined,
    (block) => block.extra === undefined,
  );
  return trimToBudget(blocks, profile, pool);
}

/** "shoulders", "shoulders and triceps", "chest, shoulders and triceps". */
function listOf(groups: readonly MuscleGroup[]): string {
  const labels = groups.map((group) => GROUP_LABEL[group]);
  const last = labels.at(-1) ?? "";
  return labels.length <= 1 ? last : `${labels.slice(0, -1).join(", ")} and ${last}`;
}

export function templateFirstCycle(
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
  startsOn: string,
  /** The cycle's length: fourteen, or a first cycle's days through Sunday. */
  dayCount: number = CYCLE_DAY_COUNT,
): PlanDraftPayload {
  const warnings: string[] = [];
  const warn = (message: string) => {
    if (!warnings.includes(message)) warnings.push(message);
  };

  const scheduled = new Set(firstWeekWorkoutOffsets(profile, startsOn));
  const shape = weekShape(scheduled.size);
  const picker = makePicker(pool);
  const lookup = candidateLookup(pool);
  const feasibleByKind = new Map<DayKind, MuscleGroup[]>();
  const feasibleFor = (kind: DayKind) => {
    const known = feasibleByKind.get(kind);
    if (known) return known;
    const groups = coverageFeasible(kind, profile, pool);
    feasibleByKind.set(kind, groups);
    return groups;
  };

  if (scheduled.size === 0) {
    warn("No training days were available, so this cycle is all rest.");
  }
  if (pool.length === 0) {
    warn("No exercises matched the equipment on hand, so no workouts were planned.");
  }

  // Week one only. Every later date copies the day on the same weekday, so the
  // schedule stays honest and each week has the same sessions to beat — which
  // is what the cycle is for. The same layout the model's week goes through, so
  // there is one implementation of "the week, repeated across the cycle".
  const firstWeek: PlanDraftDay[] = [];
  let trainingIndex = 0;

  for (let dayOffset = 0; dayOffset < WEEK_DAY_COUNT; dayOffset += 1) {
    if (!scheduled.has(dayOffset)) {
      firstWeek.push({ dayOffset, name: "Rest", isRest: true, exercises: [] });
      continue;
    }

    const template = shape.rotation[
      trainingIndex % shape.rotation.length
    ] as DayTemplate;
    trainingIndex += 1;

    const blocks = fillDay(template, dayOffset, picker, profile, warn);
    // The lifting's own share of the session: the band less the cardio block
    // when cardio is on. The block is placed after the fill.
    let trimmed = trimToBudget(blocks, profile, pool);

    // The picker spreads the week's lifts, and a pricier pick can push a group
    // out that a cheaper one would have kept. A day that lost a group the
    // template can fit is written again from the picks the check itself makes.
    if (template.kind) {
      const feasible = feasibleFor(template.kind);
      const lost = groupsMissingFrom(
        template.kind,
        trimmed.day.exercises,
        lookup,
      ).filter((group) => feasible.includes(group));
      if (lost.length > 0) {
        trimmed = requiredOnlyDay(template, dayOffset, profile, pool);
      }
    }

    if (template.kind && trimmed.droppedGroups.length > 0) {
      warn(
        `A ${String(profile.maxWorkoutMinutes)}-minute workout leaves no room for ${listOf(trimmed.droppedGroups)} on ${KIND_LABEL[template.kind]} days.`,
      );
    }

    if (trimmed.day.exercises.length === 0 && profile.workoutsPerWeek != null) {
      throw new UnsupportedScheduleError(
        `The current template cannot fill ${String(profile.workoutsPerWeek)} workouts per week with your available exercises and ${String(profile.maxWorkoutMinutes)}-minute limit. Review your equipment, restrictions, workout length, or requested frequency in Settings, then generate again.`,
      );
    }

    if (blocks.length > 0 && trimmed.day.exercises.length === 0) {
      warn(
        `A ${String(profile.maxWorkoutMinutes)}-minute limit is too short for a full workout, so some days are rest.`,
      );
    }

    const isRest = trimmed.day.exercises.length === 0;
    firstWeek.push({
      dayOffset,
      name: isRest ? "Rest" : template.name,
      isRest,
      exercises: trimmed.day.exercises,
      ...(isRest || trimmed.day.groups.length === 0
        ? {}
        : { groups: trimmed.day.groups }),
    });
  }

  // Trimming made each day fit; filling makes it use the time the user has,
  // and the cardio block takes the time the lifting was left without.
  const filled = fillDaysToBudget(firstWeek, profile, pool);
  filled.warnings.forEach(warn);
  const withCardio = applyCardioBlock(filled.days, profile, pool);
  withCardio.warnings.forEach(warn);
  const days = layWeekOntoCycle(withCardio.days, dayCount);

  const sessionsPerWeek = filled.days.filter((day) => !day.isRest).length;

  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: `First cycle: ${shape.label}`,
    summary: summarize(shape.label, sessionsPerWeek),
    warnings,
    days,
  };
}

/**
 * The day's blocks drawn from the picker: `include` limits it to the blocks a
 * check wants, and a slot a candidate cannot be prescribed for hands over to the
 * next candidate rather than leaving the block short.
 */
function fillDay(
  template: DayTemplate,
  dayOffset: number,
  picker: ReturnType<typeof makePicker>,
  profile: PlannerProfile,
  warn: (message: string) => void,
  include: (block: Block) => boolean = () => true,
): BuiltBlock[] {
  const blocks: BuiltBlock[] = [];
  const usedToday = new Set<string>();

  const plan = (slot: Slot, kind: SlotKind, block: Block) => {
    if (!picker.has(slot)) {
      // An extra is a bonus: a pool without it has lost nothing to say.
      if (block.extra === undefined) {
        const subject =
          slot.bucket ?? (block.covers ? GROUP_LABEL[block.covers] : undefined);
        if (subject) {
          warn(`No ${subject} exercises are available with the equipment on hand.`);
        }
      }
      return null;
    }

    const rejected = new Set<string>();
    for (;;) {
      const candidate = picker.next(slot, new Set([...usedToday, ...rejected]), kind);
      if (!candidate) return null;
      const planned = planExercise(candidate, profile, kind);
      if (planned) {
        usedToday.add(candidate.exerciseId);
        return planned;
      }
      rejected.add(candidate.exerciseId);
    }
  };

  const placement = (block: Block): Placement => ({
    ...(block.covers === undefined ? {} : { covers: block.covers }),
    ...(block.extra === undefined ? {} : { extra: block.extra }),
  });

  for (const block of template.blocks.filter(include)) {
    if ("slot" in block) {
      const planned = plan(block.slot, block.kind, block);
      if (planned) {
        blocks.push({ exercises: [planned], group: null, ...placement(block) });
      }
      continue;
    }

    const members = block.slots
      .map((slot) => plan(slot, block.kind, block))
      .filter((planned): planned is PlanDraftExercise => planned !== null);

    if (members.length >= 2) {
      // Unique within the week; the mirror re-keys the copies on later dates.
      const id = `d${String(dayOffset)}-${block.label.toLowerCase()}`;
      blocks.push({
        exercises: members.map((member) => ({ ...member, groupId: id })),
        group: {
          id,
          kind: block.kind,
          label: block.label,
          rounds: members[0]?.sets ?? 1,
          restSecondsAfter: profileRestSeconds(profile, "group"),
        },
        ...placement(block),
      });
    } else if (members[0]) {
      // A group of one is not a group: the lone member rests like an accessory.
      blocks.push({
        exercises: [
          { ...members[0], restSeconds: profileRestSeconds(profile, "accessory") },
        ],
        group: null,
        ...placement(block),
      });
    }
  }

  return blocks;
}

function flatten(blocks: readonly BuiltBlock[]): BuiltDay {
  return {
    exercises: blocks.flatMap((block) => block.exercises),
    groups: blocks.flatMap((block) => (block.group ? [block.group] : [])),
  };
}

/**
 * Fits the day to the session by dropping whole blocks, in the order that costs
 * the day least.
 *
 * Over the top of the band the fill aims for, it drops the extras (the last
 * added first), then a block for a group another block still works, and from
 * the end of the day: a second chest press before a day's only shoulder lift.
 * It never drops a group's only block for the band alone, and never the last
 * block for the band at all — a day whose one block sits between the band and
 * the budget is still a day. When dropping left the day under the floor, the
 * extras that fit under the band go back, in the order they were ranked.
 *
 * Only when the day still exceeds the budget itself does a group's only block
 * go, from the end of the day, and the group is reported so the plan can say so.
 * A day of blocks with no group, a full-body or upper day, is trimmed from the
 * end alone.
 */
function trimToBudget(
  blocks: readonly BuiltBlock[],
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
): TrimmedDay {
  const reserve = cardioReserveMinutes(profile);
  const floor = budgetFloorMinutes(profile.maxWorkoutMinutes, reserve);
  const ceiling = budgetCeilingMinutes(profile.maxWorkoutMinutes, reserve);
  const hardCap = profile.maxWorkoutMinutes - reserve;

  const at = (index: number) => blocks[index] as BuiltBlock;
  const kept = new Set(blocks.keys());
  const minutes = () =>
    estimateDayMinutes(
      timedDay(flatten(blocks.filter((_, index) => kept.has(index))), pool),
    );

  const extraRank = (index: number) => at(index).extra ?? 0;
  const isExtra = (index: number) => at(index).extra !== undefined;
  const latest = (indexes: readonly number[]) =>
    indexes.reduce<number | undefined>(
      (best, index) => (best === undefined || index > best ? index : best),
      undefined,
    );

  /** Whether no other required block works the group this one is for. */
  const isSoleCover = (index: number) => {
    const group = at(index).covers;
    return (
      group !== undefined &&
      !isExtra(index) &&
      ![...kept].some(
        (other) => other !== index && !isExtra(other) && at(other).covers === group,
      )
    );
  };

  /** The last-ranked extra still in the day, the later one on a tie. */
  const nextExtra = () =>
    [...kept].filter(isExtra).sort((a, b) => extraRank(b) - extraRank(a) || b - a)[0];
  const nextRedundant = () =>
    latest([...kept].filter((index) => !isExtra(index) && !isSoleCover(index)));

  const droppedExtras: number[] = [];
  while (kept.size > 1 && minutes() > ceiling) {
    const extra = nextExtra();
    const index = extra ?? nextRedundant();
    if (index === undefined) break;
    kept.delete(index);
    if (extra !== undefined) droppedExtras.push(index);
  }

  for (const index of droppedExtras.sort((a, b) => extraRank(a) - extraRank(b))) {
    if (minutes() >= floor) break;
    kept.add(index);
    if (minutes() > ceiling) kept.delete(index);
  }

  const droppedGroups: MuscleGroup[] = [];
  while (kept.size > 0 && minutes() > hardCap) {
    const extra = nextExtra();
    const index = extra ?? nextRedundant() ?? latest([...kept]);
    if (index === undefined) break;

    const group = at(index).covers;
    if (extra === undefined && group !== undefined && isSoleCover(index)) {
      droppedGroups.push(group);
    }
    kept.delete(index);
  }

  return {
    day: flatten(blocks.filter((_, index) => kept.has(index))),
    droppedGroups,
  };
}

/** Said when the answers left no day to train on. */
export const REST_CYCLE_SUMMARY =
  "A cycle of rest. Nothing could be scheduled from the answers given.";

function summarize(label: string, sessionsPerWeek: number): string {
  if (sessionsPerWeek === 0) return REST_CYCLE_SUMMARY;

  const sessions =
    sessionsPerWeek === 1 ? "one workout" : `${String(sessionsPerWeek)} workouts`;
  return `Your first cycle of ${label} training, ${sessions} a week. Each week repeats the same workouts, so every workout has a number to beat.`;
}
