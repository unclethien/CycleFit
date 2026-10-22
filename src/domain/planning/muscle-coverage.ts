import type { PlanCandidate } from "./contract";
import { bucketFor, type TemplateBucket } from "./pattern-slugs";

/**
 * Which muscle groups a training day works.
 *
 * A push day is chest, shoulders and triceps; a pull day is back, biceps and
 * traps; a leg day is legs and abs. This module says what a day is, which of
 * its required groups no row covers, and nothing else: it is pure, reads only
 * the candidates a day was drawn from, and is shared by the template (what to
 * keep when time is short), the prompt and the gates (what to ask for and what
 * to refuse), so all of them judge a day the same way.
 *
 * Coverage is read from the exercise's muscles and, where those are missing or
 * too blunt, its movement pattern. The catalog's muscle tags are coarse: a
 * chin-up is filed under biceps, a rack pull and a sumo deadlift under back, and
 * a rear-delt row under shoulders. Each restriction below exists because one of
 * those would otherwise let a day pass without the work the group stands for.
 */

export const MUSCLE_GROUPS = [
  "chest",
  "shoulders",
  "triceps",
  "back",
  "biceps",
  "traps",
  "legs",
  "abs",
] as const;

export type MuscleGroup = (typeof MUSCLE_GROUPS)[number];

/** The day shapes a coverage check applies to. Full-body and upper days are not checked. */
export type DayKind = "push" | "pull" | "legs";

export const REQUIRED_GROUPS: Readonly<Record<DayKind, readonly MuscleGroup[]>> = {
  push: ["chest", "shoulders", "triceps"],
  pull: ["back", "biceps", "traps"],
  legs: ["legs", "abs"],
};

/** The name a user reads for a group, in a warning or a prompt. */
export const GROUP_LABEL: Readonly<Record<MuscleGroup, string>> = {
  chest: "chest",
  shoulders: "shoulders",
  triceps: "triceps",
  back: "back",
  biceps: "biceps",
  traps: "traps",
  legs: "legs",
  abs: "abs",
};

/** The day name a warning uses: "on push days". */
export const KIND_LABEL: Readonly<Record<DayKind, string>> = {
  push: "push",
  pull: "pull",
  legs: "leg",
};

/** Finds the candidate behind a draft row. A row it does not know covers nothing. */
export type CandidateLookup = (exerciseId: string) => PlanCandidate | undefined;

/**
 * Patterns that settle a group on their own.
 *
 * Biceps and triceps are here and in no other table, and only for the arm
 * isolation patterns: a chin-up targets biceps and a close-grip press targets
 * triceps in the catalog, but a day of chin-ups and close-grip presses has not
 * done the curls and extensions a trainer writes the arm superset for.
 */
const PATTERN_GROUPS: Readonly<Record<string, MuscleGroup>> = {
  "horizontal-push": "chest",
  "horizontal-adduction": "chest",
  "vertical-push": "shoulders",
  "shoulder-abduction": "shoulders",
  "vertical-pull": "back",
  "horizontal-pull": "back",
  "scapular-elevation": "traps",
  "elbow-flexion": "biceps",
  "elbow-extension": "triceps",
};

/**
 * Muscles that settle a group, optionally only on a row from one of `buckets`.
 *
 * `shoulders` and `back` are limited to the buckets that train them, because
 * the catalog tags some hinges as back (rack pull, sumo deadlift) and some rows
 * as shoulders (rear-delt rows), and neither is a day's pressing or pulling.
 * Both the broad group the importer files under role `target` and the specific
 * muscle it files under `primary` are listed, since a custom exercise carries
 * only the specific one.
 */
const MUSCLE_RULES: readonly {
  group: MuscleGroup;
  muscles: ReadonlySet<string>;
  buckets?: readonly TemplateBucket[];
}[] = [
  { group: "chest", muscles: new Set(["chest", "pectoralis-major"]) },
  {
    group: "shoulders",
    muscles: new Set([
      "shoulders",
      "anterior-deltoids",
      "lateral-deltoids",
      "posterior-deltoids",
    ]),
    buckets: ["push", "arms"],
  },
  {
    group: "back",
    muscles: new Set(["back", "latissimus-dorsi"]),
    buckets: ["pull"],
  },
  { group: "traps", muscles: new Set(["trapezius", "upper-trapezius"]) },
  {
    group: "legs",
    muscles: new Set([
      "quadriceps",
      "quadriceps-femoris",
      "glutes",
      "gluteus-maximus",
      "hamstrings",
      "biceps-femoris",
    ]),
  },
  { group: "abs", muscles: new Set(["abdominals", "rectus-abdominis", "obliques"]) },
];

/**
 * The groups one exercise works. Cardio works none: a bike is not a day's legs.
 */
export function groupsOf(candidate: PlanCandidate): ReadonlySet<MuscleGroup> {
  const groups = new Set<MuscleGroup>();
  if (candidate.modality === "cardio") return groups;

  const bucket = bucketFor(candidate.patternSlug);
  const byPattern = PATTERN_GROUPS[candidate.patternSlug];
  if (byPattern) groups.add(byPattern);
  if (bucket === "knee" || bucket === "hinge") groups.add("legs");
  if (bucket === "core") groups.add("abs");

  for (const rule of MUSCLE_RULES) {
    if (rule.buckets && !rule.buckets.includes(bucket)) continue;
    if (candidate.targetMuscles?.some((slug) => rule.muscles.has(slug))) {
      groups.add(rule.group);
    }
  }

  return groups;
}

type DayRow = { exerciseId: string };

/** The rows of a day that are lifting, as candidates: cardio and unknown rows are left out. */
function strengthCandidates(
  rows: readonly DayRow[],
  lookup: CandidateLookup,
): PlanCandidate[] {
  return rows.flatMap((row) => {
    const candidate = lookup(row.exerciseId);
    return candidate && candidate.modality !== "cardio" ? [candidate] : [];
  });
}

type Vote = "push" | "pull" | "lower";

/**
 * Which kind of day a row belongs to. A press, a pull, a squat or a hinge says
 * so by its pattern. A curl, a pushdown, a lateral raise, a fly and a shrug are
 * filed under the arms or no bucket at all, so they say it by the group they
 * work: a shrug is pull work and a lateral raise is push work.
 */
function voteOf(candidate: PlanCandidate): Vote | null {
  const bucket = bucketFor(candidate.patternSlug);
  if (bucket === "push" || bucket === "pull") return bucket;
  if (bucket === "knee" || bucket === "hinge") return "lower";

  const groups = groupsOf(candidate);
  if (groups.has("chest") || groups.has("shoulders") || groups.has("triceps")) {
    return "push";
  }
  if (groups.has("back") || groups.has("biceps") || groups.has("traps")) {
    return "pull";
  }
  return null;
}

/**
 * The kind a day's name claims: "Push A", "Pull", "Legs", "Leg day". "Upper",
 * "Lower" and "Full body" claim nothing, and a name that claims two kinds
 * ("Push / Pull") claims none.
 */
function nameKind(name: string | null | undefined): DayKind | null {
  if (name === undefined || name === null) return null;
  const claimed: DayKind[] = [];
  if (/\bpush\b/i.test(name)) claimed.push("push");
  if (/\bpull\b/i.test(name)) claimed.push("pull");
  if (/\blegs?\b/i.test(name)) claimed.push("legs");
  return claimed.length === 1 ? (claimed[0] as DayKind) : null;
}

/**
 * What a day is, or null when it is none of the three.
 *
 * A day is a kind plainly when at most one row votes for another kind and the
 * kind has at least three votes for every opposing one. One stray row must not
 * switch the check off: a rear-delt row on a push day or a rack pull on a pull
 * day (a hinge, so it votes legs) still leaves the day what it is. A bare
 * majority is not enough on its own, because an upper day of four pressing rows
 * and three pulling ones, or a full-body day trimmed to a squat, a deadlift and
 * a press, is not a push day or a leg day, and holding it to one would demand
 * abs of a lower day and shoulders of a bench-and-row day.
 *
 * A day that is not plainly one kind but is named for one, and has more rows
 * for that kind than for the others together, is that kind: a "Pull" of a
 * pull-up, a row, a rack pull, a Romanian deadlift and curls is a pull day,
 * and one ambiguous day must not switch off the check for the whole week. A day
 * named "Upper" or "Full body" claims nothing, so a mixed day stays unclassified.
 */
export function classifyDay(
  rows: readonly DayRow[],
  lookup: CandidateLookup,
  name?: string | null,
): DayKind | null {
  const votes = strengthCandidates(rows, lookup).map(voteOf);
  const count = (vote: Vote) => votes.filter((cast) => cast === vote).length;
  const tally: Readonly<Record<Vote, number>> = {
    push: count("push"),
    pull: count("pull"),
    lower: count("lower"),
  };
  const opposingTo = (vote: Vote) =>
    tally.push + tally.pull + tally.lower - tally[vote];

  const plainly = (vote: Vote): boolean => {
    const opposing = opposingTo(vote);
    return tally[vote] > 0 && opposing <= 1 && tally[vote] >= 3 * opposing;
  };

  if (plainly("lower")) return "legs";
  if (plainly("push")) return "push";
  if (plainly("pull")) return "pull";

  const named = nameKind(name);
  if (named === null) return null;
  const vote: Vote = named === "legs" ? "lower" : named;
  return tally[vote] > opposingTo(vote) ? named : null;
}

/**
 * Whether the days are a push, pull and legs week: at least one day of each
 * kind. Only such a week is held to a muscle-coverage check. A full-body week or
 * an upper/lower week is out of scope however its days happen to be weighted,
 * and a two- to four-day plan with a push day and no pull day is not a split.
 */
export function isSplitWeek(
  days: readonly {
    isRest?: boolean;
    name?: string | null | undefined;
    exercises: readonly DayRow[];
  }[],
  lookup: CandidateLookup,
): boolean {
  const kinds = new Set(
    days.flatMap((day) =>
      day.isRest === true ? [] : [classifyDay(day.exercises, lookup, day.name)],
    ),
  );
  return kinds.has("push") && kinds.has("pull") && kinds.has("legs");
}

/** The groups the strength rows of a day work, whatever the day is. */
export function coveredGroups(
  rows: readonly DayRow[],
  lookup: CandidateLookup,
): ReadonlySet<MuscleGroup> {
  const covered = new Set<MuscleGroup>();
  for (const candidate of strengthCandidates(rows, lookup)) {
    for (const group of groupsOf(candidate)) covered.add(group);
  }
  return covered;
}

/** The groups a day of `kind` requires that none of `rows` covers, in the order they are required. */
export function groupsMissingFrom(
  kind: DayKind,
  rows: readonly DayRow[],
  lookup: CandidateLookup,
): MuscleGroup[] {
  const covered = coveredGroups(rows, lookup);
  return REQUIRED_GROUPS[kind].filter((group) => !covered.has(group));
}

/** The groups a classified day requires that no row of it covers, in the order they are required. */
export function missingGroups(
  day: { name?: string | null | undefined; exercises: readonly DayRow[] },
  lookup: CandidateLookup,
): MuscleGroup[] {
  const kind = classifyDay(day.exercises, lookup, day.name);
  return kind === null ? [] : groupsMissingFrom(kind, day.exercises, lookup);
}

/**
 * Whether a push or pull day carries a core circuit, which only a leg day does.
 * For a warning: a day the user or a model chose to finish on abs is still a
 * valid day.
 */
export function coreOnUpperSplit(
  day: { name?: string | null | undefined; exercises: readonly DayRow[] },
  lookup: CandidateLookup,
): boolean {
  const kind = classifyDay(day.exercises, lookup, day.name);
  if (kind !== "push" && kind !== "pull") return false;

  return strengthCandidates(day.exercises, lookup).some(
    (candidate) => bucketFor(candidate.patternSlug) === "core",
  );
}

/** One unit a day can lose: a row on its own, or a superset or circuit whole. */
export type DayUnit = { groupId: string | null; index: number };

/**
 * The unit a short day should lose next: the last one whose required groups
 * another unit still covers, and only when none is left, the last unit.
 *
 * A trim that always drops from the end takes the arm superset and the closing
 * core circuit first, which are the only work some days have for triceps, biceps
 * or abs. On a classified day this drops an extra lift for a covered group
 * before it drops a group's last unit; a day that is none of the three kinds,
 * or whose every unit is a group's only work, is trimmed from its end as ever.
 *
 * `kind` is what the day was before any trimming began, so a day does not
 * change shape as it loses rows.
 */
export function unitToDrop(
  day: { exercises: readonly (DayRow & { groupId?: string | null | undefined })[] },
  units: readonly DayUnit[],
  kind: DayKind | null,
  lookup: CandidateLookup,
): DayUnit | undefined {
  const last = units.at(-1);
  if (kind === null || last === undefined) return last;

  const required = new Set<MuscleGroup>(REQUIRED_GROUPS[kind]);
  const rowsOf = (unit: DayUnit): DayRow[] =>
    unit.groupId === null
      ? [day.exercises[unit.index] as DayRow]
      : day.exercises.filter((row) => row.groupId === unit.groupId);
  const coveredBy = units.map(
    (unit) =>
      new Set([...coveredGroups(rowsOf(unit), lookup)].filter((g) => required.has(g))),
  );

  for (let at = units.length - 1; at >= 0; at -= 1) {
    const mine = coveredBy[at] as Set<MuscleGroup>;
    const others = coveredBy.filter((_, other) => other !== at);
    const redundant = [...mine].every((group) =>
      others.some((covered) => covered.has(group)),
    );
    if (redundant) return units[at];
  }
  return last;
}

/**
 * The rows a short day must keep to hold every required group it works: for
 * each, the first row in day order that covers it. Empty for a day that is none
 * of the three kinds.
 */
export function rowsKeepingGroups<Row extends DayRow>(
  rows: readonly Row[],
  lookup: CandidateLookup,
  name?: string | null,
): Set<Row> {
  const kind = classifyDay(rows, lookup, name);
  const kept = new Set<Row>();
  if (kind === null) return kept;

  for (const group of REQUIRED_GROUPS[kind]) {
    const row = rows.find((candidate) => {
      const found = lookup(candidate.exerciseId);
      return found !== undefined && groupsOf(found).has(group);
    });
    if (row !== undefined) kept.add(row);
  }
  return kept;
}
