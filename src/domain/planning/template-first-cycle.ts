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
import { estimateDayMinutes } from "./estimate-duration";
import {
  benchAngleOf,
  type HingeStyle,
  hingeStyleOf,
  isCloseGrip,
  type KneeStyle,
  kneeStyleOf,
} from "./exercise-name-traits";
import { applyCardioBlock } from "./cardio-block";
import { cardioReserveMinutes } from "./day-kind";
import { budgetCeilingMinutes, fillDaysToBudget, timedDay } from "./fill-to-budget";
import { layWeekOntoCycle } from "./mirror-week";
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
 * isolation — a chest day is a flat press, an incline press, a decline or
 * close-grip press, then a fly. The two opening lifts are a 15, 12, 10, 10
 * pyramid, the arm work is a superset, and the day finishes on a core circuit.
 *
 * Lower-body slots name the lift, not just the pattern, because a squat, a
 * sumo deadlift, a Romanian deadlift and a rack pull are different lifts. A leg
 * day is a sumo (or conventional) deadlift, a squat, a Romanian deadlift, a hip
 * extension and a single-leg superset of a split squat and a lunge or step-up,
 * and it carries no pressing, pulling or arm work.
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
 * One exercise slot: the patterns it prefers, in order, and the bucket it falls
 * back to when none of them is in the pool. `variants` are the kinds of lift it
 * wants, best first, tried before the plain patterns.
 */
type Slot = {
  patterns: readonly string[];
  bucket: Exclude<TemplateBucket, "other">;
  variants?: readonly Variant[];
};

/**
 * A run of the day. Blocks are in priority order: the estimator trims whole
 * blocks from the end, so a short session loses the core circuit before the
 * arm superset and the superset before an accessory.
 */
type Block =
  | { kind: Extract<SlotKind, "main" | "accessory">; slot: Slot }
  | { kind: "superset" | "circuit"; label: string; slots: readonly Slot[] };

type DayTemplate = { name: string; blocks: readonly Block[] };

const main = (slot: Slot): Block => ({ kind: "main", slot });
const accessory = (slot: Slot): Block => ({ kind: "accessory", slot });
const superset = (label: string, slots: readonly Slot[]): Block => ({
  kind: "superset",
  label,
  slots,
});

const flatPress: Slot = {
  patterns: ["horizontal-push"],
  bucket: "push",
  variants: ["flat"],
};
const inclinePress: Slot = {
  patterns: ["horizontal-push"],
  bucket: "push",
  variants: ["incline"],
};
const lowerChestPress: Slot = {
  patterns: ["horizontal-push"],
  bucket: "push",
  variants: ["decline-or-close-grip"],
};
/** A fly is `horizontal-adduction`, which no bucket names, so it is asked for by pattern. */
const fly: Slot = { patterns: ["horizontal-adduction"], bucket: "push" };
const verticalPull: Slot = { patterns: ["vertical-pull"], bucket: "pull" };
const row: Slot = { patterns: ["horizontal-pull"], bucket: "pull" };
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
const hipExtension: Slot = { patterns: ["hip-extension"], bucket: "hinge" };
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
const triceps: Slot = { patterns: ["elbow-extension"], bucket: "arms" };
const biceps: Slot = { patterns: ["elbow-flexion"], bucket: "arms" };
const core: Slot = { patterns: [], bucket: "core" };

const coreCircuit: Block = {
  kind: "circuit",
  label: "Core",
  slots: [core, core, core],
};

const FULL_BODY: readonly Block[] = [
  main(squat),
  main(flatPress),
  accessory(romanianDeadlift),
  accessory(row),
  superset("Arms", [triceps, biceps]),
  coreCircuit,
];
const UPPER: readonly Block[] = [
  main(flatPress),
  main(row),
  accessory(inclinePress),
  accessory(verticalPull),
  superset("Arms", [triceps, biceps]),
  coreCircuit,
];
const LOWER: readonly Block[] = [
  main(squat),
  main(conventionalDeadlift),
  accessory(splitSquat),
  accessory(romanianDeadlift),
  accessory(carry),
  coreCircuit,
];
const PUSH_DAY: readonly Block[] = [
  main(flatPress),
  main(inclinePress),
  accessory(lowerChestPress),
  accessory(fly),
  superset("Triceps", [triceps, triceps]),
  coreCircuit,
];
const PULL_DAY: readonly Block[] = [
  main(verticalPull),
  main(row),
  accessory(rackPull),
  accessory({ patterns: ["horizontal-pull", "vertical-pull"], bucket: "pull" }),
  superset("Biceps", [biceps, biceps]),
  coreCircuit,
];
const LEG_DAY: readonly Block[] = [
  main(sumoDeadlift),
  main(squat),
  accessory(romanianDeadlift),
  accessory(hipExtension),
  superset("Legs", [splitSquat, lungeOrStepUp]),
];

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
      rotation: [
        { name: "Push", blocks: PUSH_DAY },
        { name: "Pull", blocks: PULL_DAY },
        { name: "Legs", blocks: LEG_DAY },
      ],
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
 * Hands out exercises for slots, a different one each time it is asked.
 *
 * A slot is tried at several widths — its patterns at each variant it names in
 * turn, its patterns at any variant, then its whole bucket — so a pool without
 * a decline press still gives the lower-chest slot a press, and one without a
 * sumo deadlift still gives the leg day a hinge, rather than nothing. The cursor is per
 * width and shared across the week, so a three-day full-body week gets three
 * different squats rather than the same one on Monday, Wednesday and Friday. It
 * wraps when a list runs short — repeating is better than an empty slot.
 *
 * Cardio is never handed out here. It is a block the app places after the
 * lifting, not a lift, and its `locomotion` pattern would otherwise fill a
 * carry slot.
 */
/**
 * Whether a lift takes a weight. The importer files a bodyweight move that uses
 * a box or a bench as `strength`, so the equipment is read as well.
 */
function isLoaded(candidate: PlanCandidate): boolean {
  return (
    candidate.modality !== "bodyweight" && candidate.equipmentSlug !== "bodyweight"
  );
}

function makePicker(pool: readonly PlanCandidate[]) {
  const liftable = pool.filter((candidate) => candidate.modality !== "cardio");
  const cursor = new Map<string, number>();

  const widths = (slot: Slot) => {
    const inPatterns = (candidate: PlanCandidate) =>
      slot.patterns.includes(candidate.patternSlug);
    return [
      ...(slot.patterns.length > 0 ? (slot.variants ?? []) : []).map((variant) => ({
        key: `${slot.patterns.join("+")}@${variant}`,
        matches: (candidate: PlanCandidate) =>
          inPatterns(candidate) && wantsVariant(candidate, variant),
      })),
      ...(slot.patterns.length > 0
        ? [{ key: slot.patterns.join("+"), matches: inPatterns }]
        : []),
      {
        key: `bucket:${slot.bucket}`,
        matches: (candidate: PlanCandidate) =>
          bucketFor(candidate.patternSlug) === slot.bucket,
      },
    ];
  };

  return {
    has: (slot: Slot) =>
      liftable.some(
        (candidate) =>
          bucketFor(candidate.patternSlug) === slot.bucket ||
          slot.patterns.includes(candidate.patternSlug),
      ),
    /**
     * The next candidate for the slot that this day has not used yet. A main
     * lift is a loaded pyramid, so at each width it takes a loaded lift before
     * a bodyweight one.
     */
    next: (slot: Slot, usedToday: ReadonlySet<string>, kind: SlotKind) => {
      for (const width of widths(slot)) {
        const passes =
          kind === "main"
            ? [
                {
                  key: `${width.key}#loaded`,
                  matches: (candidate: PlanCandidate) =>
                    width.matches(candidate) && isLoaded(candidate),
                },
                width,
              ]
            : [width];

        for (const pass of passes) {
          const available = liftable.filter(pass.matches);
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

/** One planned block: its rows, and its group when it is a superset or circuit. */
type BuiltBlock = { exercises: PlanDraftExercise[]; group: PlanDraftGroup | null };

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

  if (scheduled.size === 0) {
    warn("No training days were available, so this cycle is all rest.");
  }
  if (pool.length === 0) {
    warn("No exercises matched the equipment on hand, so no sessions were planned.");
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
    const trimmed = trimToBudget(
      blocks,
      profile.maxWorkoutMinutes,
      cardioReserveMinutes(profile),
      pool,
    );

    if (trimmed.exercises.length === 0 && profile.workoutsPerWeek != null) {
      throw new UnsupportedScheduleError(
        `The current template cannot fill ${String(profile.workoutsPerWeek)} workouts per week with your available exercises and ${String(profile.maxWorkoutMinutes)}-minute limit. Review your equipment, restrictions, session time, or requested frequency in Settings, then generate again.`,
      );
    }

    if (blocks.length > 0 && trimmed.exercises.length === 0) {
      warn(
        `A ${String(profile.maxWorkoutMinutes)}-minute session is too short for a full workout, so some days are rest.`,
      );
    }

    const isRest = trimmed.exercises.length === 0;
    firstWeek.push({
      dayOffset,
      name: isRest ? "Rest" : template.name,
      isRest,
      exercises: trimmed.exercises,
      ...(isRest || trimmed.groups.length === 0 ? {} : { groups: trimmed.groups }),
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

function fillDay(
  template: DayTemplate,
  dayOffset: number,
  picker: ReturnType<typeof makePicker>,
  profile: PlannerProfile,
  warn: (message: string) => void,
): BuiltBlock[] {
  const blocks: BuiltBlock[] = [];
  const usedToday = new Set<string>();

  const plan = (slot: Slot, kind: SlotKind) => {
    if (!picker.has(slot)) {
      warn(`No ${slot.bucket} exercises are available with the equipment on hand.`);
      return null;
    }
    const candidate = picker.next(slot, usedToday, kind);
    if (!candidate) return null;
    const planned = planExercise(candidate, profile, kind);
    if (!planned) return null;
    usedToday.add(candidate.exerciseId);
    return planned;
  };

  for (const block of template.blocks) {
    if ("slot" in block) {
      const planned = plan(block.slot, block.kind);
      if (planned) blocks.push({ exercises: [planned], group: null });
      continue;
    }

    const members = block.slots
      .map((slot) => plan(slot, block.kind))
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
      });
    } else if (members[0]) {
      // A group of one is not a group: the lone member rests like an accessory.
      blocks.push({
        exercises: [
          { ...members[0], restSeconds: profileRestSeconds(profile, "accessory") },
        ],
        group: null,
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
 * Drops whole blocks from the end until the day fits.
 *
 * From the end because the block order is a priority order: the compound that
 * opens the day is the one worth keeping when there is only time for two
 * things, and the core circuit at the bottom is what a short session loses.
 * Whole blocks, because half a superset is not a superset.
 *
 * It trims to the top of the band the fill aims for, not to the budget itself,
 * so a day is not built to the minute and left no room to run long — but never
 * trims the last block for that reason alone: a day whose one block sits between
 * the band and the budget is still a day.
 */
function trimToBudget(
  blocks: readonly BuiltBlock[],
  maxWorkoutMinutes: number,
  reserveMinutes: number,
  pool: readonly PlanCandidate[],
): BuiltDay {
  const kept = [...blocks];
  const ceiling = budgetCeilingMinutes(maxWorkoutMinutes, reserveMinutes);
  const hardCap = maxWorkoutMinutes - reserveMinutes;
  const minutes = () => estimateDayMinutes(timedDay(flatten(kept), pool));

  while (kept.length > 1 && minutes() > ceiling) kept.pop();
  while (kept.length > 0 && minutes() > hardCap) kept.pop();

  return flatten(kept);
}

/** Said when the answers left no day to train on. */
export const REST_CYCLE_SUMMARY =
  "A cycle of rest. Nothing could be scheduled from the answers given.";

function summarize(label: string, sessionsPerWeek: number): string {
  if (sessionsPerWeek === 0) return REST_CYCLE_SUMMARY;

  const sessions =
    sessionsPerWeek === 1 ? "one session" : `${String(sessionsPerWeek)} sessions`;
  return `Your first cycle of ${label} training, ${sessions} a week. Each week repeats the same sessions, so every session has a number to beat.`;
}
