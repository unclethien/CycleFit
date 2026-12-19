import { z } from "zod";

import { bucketFor } from "../../../domain/planning/pattern-slugs.ts";
import {
  OPENGYM_REPOSITORY,
  type BodyPart,
  type BundleCategory,
  type BundleEntry,
  type BundleEquipment,
  type SecondaryMuscle,
  type TargetMuscle,
} from "./bundle-schema.ts";
import difficultyOverridesJson from "./data/difficulty-overrides.json" with { type: "json" };
import equipmentOverridesJson from "./data/equipment-overrides.json" with { type: "json" };
import modalityOverridesJson from "./data/modality-overrides.json" with { type: "json" };
import nameOverridesJson from "./data/name-overrides.json" with { type: "json" };
import patternOverridesJson from "./data/pattern-overrides.json" with { type: "json" };

/**
 * The catalogue bundle's vocabulary, mapped onto CycleFit's catalog.
 *
 * `toCatalogRow` turns one bundle entry into every column and join the app
 * reads: equipment, muscle roles, movement patterns, the logging type, the
 * side, the assisted flag, a difficulty, mechanics, the library facets and the
 * per-row provenance. The importer writes what it returns; nothing here touches
 * a database, so every rule is unit-tested over the whole bundle.
 *
 * Three readers shape the rules. The planner joins on the rank-1 pattern and
 * the primary equipment (`planning-candidates.ts`), so every entry gets both.
 * The progression default reads the broad `target` group (`HEAVY_TARGET_GROUPS`)
 * and the day-coverage gate reads `target` then `primary`, so the broad group is
 * always `target` and the specific muscle `primary`, as the workbook filed them.
 * The candidate pool admits an unrated row at every ceiling, so difficulty is
 * never null.
 *
 * Rules come first and five reviewed files in `data/` win over them, keyed by
 * the upstream id: equipment, patterns, difficulty, the logging type and the
 * name. Every
 * vocabulary row is named by an existing slug where one exists; the importer
 * resolves rows by slug, then by name.
 *
 * Plain-node safe for the importer script: relative imports only.
 */

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

/**
 * Equipment rows the mapping can name. All but five already exist (migrations
 * 0010, 0025, 0026 and the workbook import); `machine`, `smith-machine`,
 * `stepmill`, `ski-erg` and `jump-rope` are new. `category` is the picker bucket
 * a migration should give a new row (`equipment-presets.ts`).
 */
export const EQUIPMENT_VOCABULARY = {
  bodyweight: { name: "Bodyweight", category: "bodyweight" },
  dumbbell: { name: "Dumbbell", category: "commercial-gym" },
  barbell: { name: "Barbell", category: "commercial-gym" },
  "ez-bar": { name: "EZ Bar", category: "commercial-gym" },
  "trap-bar": { name: "Trap Bar", category: "commercial-gym" },
  cable: { name: "Cable", category: "commercial-gym" },
  kettlebell: { name: "Kettlebell", category: "commercial-gym" },
  "weight-plate": { name: "Weight Plate", category: "commercial-gym" },
  landmine: { name: "Landmine", category: "commercial-gym" },
  "medicine-ball": { name: "Medicine Ball", category: "commercial-gym" },
  "bench-flat": { name: "Bench (Flat)", category: "commercial-gym" },
  "bench-incline": { name: "Bench (Incline)", category: "commercial-gym" },
  "bench-decline": { name: "Bench (Decline)", category: "commercial-gym" },
  "pull-up-bar": { name: "Pull Up Bar", category: "commercial-gym" },
  "resistance-band": { name: "Resistance Band", category: "home-basic" },
  "stability-ball": { name: "Stability Ball", category: "home-basic" },
  "ab-wheel": { name: "Ab Wheel", category: "home-basic" },
  sled: { name: "Sled", category: "specialty" },
  tire: { name: "Tire", category: "specialty" },
  "heavy-sandbag": { name: "Heavy Sandbag", category: "specialty" },
  "battle-ropes": { name: "Battle Ropes", category: "specialty" },
  "climbing-rope": { name: "Climbing Rope", category: "specialty" },
  treadmill: { name: "Treadmill", category: "commercial-gym" },
  "stationary-bike": { name: "Stationary Bike", category: "commercial-gym" },
  "rowing-machine": { name: "Rowing Machine", category: "commercial-gym" },
  elliptical: { name: "Elliptical", category: "commercial-gym" },
  "arm-ergometer": { name: "Arm Ergometer", category: "commercial-gym" },
  machine: { name: "Machine", category: "commercial-gym" },
  "smith-machine": { name: "Smith Machine", category: "commercial-gym" },
  stepmill: { name: "Stepmill", category: "commercial-gym" },
  "ski-erg": { name: "Ski Erg", category: "commercial-gym" },
  "jump-rope": { name: "Jump Rope", category: "home-basic" },
} as const satisfies Record<string, { name: string; category: string }>;

export type EquipmentSlug = keyof typeof EQUIPMENT_VOCABULARY;

/**
 * Muscle rows the mapping can name, with the broad group each specific muscle
 * sits under (`muscles.parent_id`). Names and slugs are the workbook's own, so
 * every one already exists; `parent` is only used when a row has to be created
 * on an empty catalog.
 */
export const MUSCLE_VOCABULARY = {
  abdominals: { name: "Abdominals", parent: null },
  abductors: { name: "Abductors", parent: null },
  adductors: { name: "Adductors", parent: null },
  back: { name: "Back", parent: null },
  biceps: { name: "Biceps", parent: null },
  calves: { name: "Calves", parent: null },
  chest: { name: "Chest", parent: null },
  forearms: { name: "Forearms", parent: null },
  glutes: { name: "Glutes", parent: null },
  hamstrings: { name: "Hamstrings", parent: null },
  "hip-flexors": { name: "Hip Flexors", parent: null },
  quadriceps: { name: "Quadriceps", parent: null },
  shins: { name: "Shins", parent: null },
  shoulders: { name: "Shoulders", parent: null },
  trapezius: { name: "Trapezius", parent: null },
  triceps: { name: "Triceps", parent: null },
  "anterior-deltoids": { name: "Anterior Deltoids", parent: "shoulders" },
  "lateral-deltoids": { name: "Lateral Deltoids", parent: "shoulders" },
  "posterior-deltoids": { name: "Posterior Deltoids", parent: "shoulders" },
  infraspinatus: { name: "Infraspinatus", parent: "shoulders" },
  "latissimus-dorsi": { name: "Latissimus Dorsi", parent: "back" },
  rhomboids: { name: "Rhomboids", parent: "back" },
  "erector-spinae": { name: "Erector Spinae", parent: "back" },
  "upper-trapezius": { name: "Upper Trapezius", parent: "trapezius" },
  "levator-scapulae": { name: "Levator Scapulae", parent: "trapezius" },
  "pectoralis-major": { name: "Pectoralis Major", parent: "chest" },
  "serratus-anterior": { name: "Serratus Anterior", parent: "chest" },
  "rectus-abdominis": { name: "Rectus Abdominis", parent: "abdominals" },
  obliques: { name: "Obliques", parent: "abdominals" },
  "biceps-brachii": { name: "Biceps Brachii", parent: "biceps" },
  brachialis: { name: "Brachialis", parent: "biceps" },
  brachioradialis: { name: "Brachioradialis", parent: "forearms" },
  "flexor-carpi-radialis": { name: "Flexor Carpi Radialis", parent: "forearms" },
  "triceps-brachii": { name: "Triceps Brachii", parent: "triceps" },
  "gluteus-maximus": { name: "Gluteus Maximus", parent: "glutes" },
  "gluteus-medius": { name: "Gluteus Medius", parent: "glutes" },
  iliopsoas: { name: "Iliopsoas", parent: "hip-flexors" },
  "quadriceps-femoris": { name: "Quadriceps Femoris", parent: "quadriceps" },
  "biceps-femoris": { name: "Biceps Femoris", parent: "hamstrings" },
  "adductor-magnus": { name: "Adductor Magnus", parent: "adductors" },
  gastrocnemius: { name: "Gastrocnemius", parent: "calves" },
  soleus: { name: "Soleus", parent: "calves" },
  "tibialis-anterior": { name: "Tibialis Anterior", parent: "shins" },
  "tibialis-posterior": { name: "Tibialis Posterior", parent: "shins" },
} as const satisfies Record<string, { name: string; parent: string | null }>;

export type MuscleSlug = keyof typeof MUSCLE_VOCABULARY;
type MuscleGroupSlug = {
  [Slug in MuscleSlug]: (typeof MUSCLE_VOCABULARY)[Slug]["parent"] extends null
    ? Slug
    : never;
}[MuscleSlug];

/**
 * Movement patterns the mapping can name. Every slug but `knee-flexion` (leg
 * curls, new) is a workbook pattern that already exists.
 */
export const PATTERN_VOCABULARY = {
  "horizontal-push": "Horizontal Push",
  "vertical-push": "Vertical Push",
  "horizontal-pull": "Horizontal Pull",
  "vertical-pull": "Vertical Pull",
  "horizontal-adduction": "Horizontal Adduction",
  "shoulder-abduction": "Shoulder Abduction",
  "shoulder-flexion": "Shoulder Flexion",
  "shoulder-external-rotation": "Shoulder External Rotation",
  "shoulder-internal-rotation": "Shoulder Internal Rotation",
  "scapular-elevation": "Scapular Elevation",
  "hip-hinge": "Hip Hinge",
  "hip-extension": "Hip Extension",
  "hip-dominant": "Hip Dominant",
  "knee-dominant": "Knee Dominant",
  "knee-flexion": "Knee Flexion",
  "hip-abduction": "Hip Abduction",
  "hip-adduction": "Hip Adduction",
  "hip-flexion": "Hip Flexion",
  "ankle-plantar-flexion": "Ankle Plantar Flexion",
  "ankle-dorsiflexion": "Ankle Dorsiflexion",
  "anti-extension": "Anti-Extension",
  "anti-rotational": "Anti-Rotational",
  "anti-lateral-flexion": "Anti-Lateral Flexion",
  rotational: "Rotational",
  "spinal-flexion": "Spinal Flexion",
  "lateral-flexion": "Lateral Flexion",
  "isometric-hold": "Isometric Hold",
  "loaded-carry": "Loaded Carry",
  locomotion: "Locomotion",
  "elbow-flexion": "Elbow Flexion",
  "elbow-extension": "Elbow Extension",
  "wrist-flexion": "Wrist Flexion",
  "wrist-extension": "Wrist Extension",
  other: "Other",
} as const satisfies Record<string, string>;

export type PatternSlug = keyof typeof PATTERN_VOCABULARY;

// ---------------------------------------------------------------------------
// The row spec the importer writes
// ---------------------------------------------------------------------------

export type CatalogModality =
  "strength" | "bodyweight" | "isometric" | "distance" | "cardio";
export type CatalogDifficulty = "beginner" | "intermediate" | "advanced";

/** The source the importer upserts into `exercise_sources`. */
export const OPENGYM_SOURCE = {
  name: "openGym",
  url: `https://${OPENGYM_REPOSITORY}`,
  license: "AGPL-3.0",
  attribution: "openGym",
} as const;

const EXERCISEDB_LICENSE =
  "MIT (ExerciseDB v1 names, muscles and instructions); AGPL-3.0 (description)";
const EXERCISEDB_ATTRIBUTION = "openGym; ExerciseDB (MIT)";

/**
 * Everything the importer needs to write one catalog row and its joins.
 *
 * - `slugStem` is `slugify(name)`; the importer suffixes it against every slug
 *   already in the table.
 * - `equipment[0]` is the primary row; the rest are `secondary`.
 * - `muscles` lists the broad group as `target`, the specific muscle as
 *   `primary` (absent when upstream names only a group) and the rest as
 *   `secondary`. A muscle appears at most once.
 * - `patterns` holds rank 1 and, when the name combines two movements, rank 2.
 * - `provenance.externalSourceId` is the upstream id, the importer's match key.
 */
export type CatalogRowSpec = {
  name: string;
  slugStem: string;
  description: string | null;
  instructions: string | null;
  modality: CatalogModality;
  laterality: "bilateral" | "unilateral";
  assisted: boolean;
  difficulty: CatalogDifficulty;
  mechanics: "compound" | "isolation";
  category: string;
  bodyRegion: string;
  equipment: { slug: EquipmentSlug; name: string; role: "primary" | "secondary" }[];
  muscles: {
    slug: MuscleSlug;
    name: string;
    role: "target" | "primary" | "secondary";
  }[];
  patterns: { slug: PatternSlug; name: string; rank: 1 | 2 }[];
  provenance: {
    sourceName: string;
    sourceVersion: string;
    externalSourceId: string;
    license: string;
    attribution: string;
  };
};

// ---------------------------------------------------------------------------
// Overrides (reviewed, keyed by upstream id)
// ---------------------------------------------------------------------------

const equipmentSlugSchema = z.enum(
  Object.keys(EQUIPMENT_VOCABULARY) as [EquipmentSlug, ...EquipmentSlug[]],
);
const patternSlugSchema = z.enum(
  Object.keys(PATTERN_VOCABULARY) as [PatternSlug, ...PatternSlug[]],
);
const idSchema = z.string().regex(/^\d{4,5}$/);
const note = z.string().min(1).max(300);

export const equipmentOverridesSchema = z.record(
  idSchema,
  z.strictObject({
    primary: equipmentSlugSchema,
    secondary: z.array(equipmentSlugSchema).max(3).optional(),
    note,
  }),
);
export const patternOverridesSchema = z.record(
  idSchema,
  z.strictObject({ patterns: z.array(patternSlugSchema).min(1).max(2), note }),
);
export const difficultyOverridesSchema = z.record(
  idSchema,
  z.strictObject({
    difficulty: z.enum(["beginner", "intermediate", "advanced"]),
    note,
  }),
);
export const modalityOverridesSchema = z.record(
  idSchema,
  z.strictObject({
    modality: z.enum(["strength", "bodyweight", "isometric", "distance", "cardio"]),
    note,
  }),
);

export const nameOverridesSchema = z.record(
  idSchema,
  z.strictObject({ name: z.string().min(1).max(120), note }),
);

/** Parsed once at load: a malformed override file stops the import before any row. */
export const OVERRIDES = {
  equipment: equipmentOverridesSchema.parse(equipmentOverridesJson),
  patterns: patternOverridesSchema.parse(patternOverridesJson),
  difficulty: difficultyOverridesSchema.parse(difficultyOverridesJson),
  modality: modalityOverridesSchema.parse(modalityOverridesJson),
  names: nameOverridesSchema.parse(nameOverridesJson),
} as const;

// ---------------------------------------------------------------------------
// Name
// ---------------------------------------------------------------------------

/** Tokens written in capitals: kit names, letter shapes and abbreviations. */
export const ACRONYMS: Readonly<Record<string, string>> = {
  ez: "EZ",
  sz: "SZ",
  rdl: "RDL",
  trx: "TRX",
  jm: "JM",
  ghd: "GHD",
  kas: "KAS",
  pov: "POV",
  ube: "UBE",
  v: "V",
  t: "T",
  y: "Y",
  w: "W",
  l: "L",
  z: "Z",
  x: "X",
  b: "B",
};

/** Joining words that stay lowercase unless they open the name or a bracket. */
const MINOR_WORDS = new Set([
  "a",
  "an",
  "and",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
  // "v. 2" is upstream's version marker, not the letter V.
  "v.",
]);

/** Upstream names are lowercase ("barbell bench press"); the library shows title case. */
export function titleCase(name: string): string {
  let atStart = true;

  return name.replace(/[^\s\-/()]+|[\s\-/()]/g, (token) => {
    if (/^[\s\-/()]$/.test(token)) {
      if (token === "(") atStart = true;
      return token;
    }

    const opensName = atStart;
    atStart = false;
    const acronym = ACRONYMS[token];
    if (acronym) return acronym;
    if (!opensName && MINOR_WORDS.has(token)) return token;
    return token.charAt(0).toUpperCase() + token.slice(1);
  });
}

/** URL-safe identity for an exercise name, the same rule the workbook import used. */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Upstream steps as one numbered plain-text field. */
export function joinInstructions(steps: readonly string[]): string | null {
  if (steps.length === 0) return null;
  return steps.map((step, index) => `${String(index + 1)}. ${step}`).join("\n");
}

// ---------------------------------------------------------------------------
// Equipment
// ---------------------------------------------------------------------------

/** Upstream equipment whose CycleFit row does not depend on the entry. */
const DIRECT_EQUIPMENT: Partial<Record<BundleEquipment, EquipmentSlug>> = {
  "body weight": "bodyweight",
  dumbbell: "dumbbell",
  barbell: "barbell",
  "olympic barbell": "barbell",
  "ez barbell": "ez-bar",
  "trap bar": "trap-bar",
  cable: "cable",
  kettlebell: "kettlebell",
  band: "resistance-band",
  "resistance band": "resistance-band",
  "weight plate": "weight-plate",
  landmine: "landmine",
  "medicine ball": "medicine-ball",
  "stability ball": "stability-ball",
  "wheel roller": "ab-wheel",
  "stationary bike": "stationary-bike",
  "elliptical machine": "elliptical",
  "upper body ergometer": "arm-ergometer",
  "stepmill machine": "stepmill",
  "skierg machine": "ski-erg",
  "smith machine": "smith-machine",
  "leverage machine": "machine",
};

/** Machines that are cardio kit; their entries name the real machine in the overrides. */
export const CARDIO_EQUIPMENT: ReadonlySet<EquipmentSlug> = new Set<EquipmentSlug>([
  "treadmill",
  "stationary-bike",
  "rowing-machine",
  "elliptical",
  "arm-ergometer",
  "stepmill",
  "ski-erg",
]);

/**
 * Kit that puts an external load on a movement: the app's loaded list
 * (`exercise-load.ts`) plus the machines, which are loaded by their stack.
 */
export const LOADED_EQUIPMENT: ReadonlySet<EquipmentSlug> = new Set<EquipmentSlug>([
  "barbell",
  "dumbbell",
  "ez-bar",
  "trap-bar",
  "cable",
  "kettlebell",
  "weight-plate",
  "landmine",
  "medicine-ball",
  "sled",
  "heavy-sandbag",
  "machine",
  "smith-machine",
]);

function ruleEquipment(entry: BundleEntry, name: string): EquipmentSlug {
  const direct = DIRECT_EQUIPMENT[entry.equipment];
  if (direct) return direct;

  switch (entry.equipment) {
    case "sled machine":
      // A push sled is the sled CycleFit already has; the rest are leg presses
      // and hack squats on a sled frame.
      return entry.machineKind === "push-sled" ? "sled" : "machine";
    case "assisted":
      // Upstream's "assisted" names the help, not a machine: a real machine
      // has a machine kind, and the rest are partner, towel or band help.
      if (entry.machineKind !== undefined && entry.machineKind !== "none") {
        return "machine";
      }
      return /\bband\b/.test(name) ? "resistance-band" : "bodyweight";
    case "rope":
      if (/\bbattl/.test(name)) return "battle-ropes";
      if (/\bjump rope\b|\bskip(ping)? rope\b|\bdouble under/.test(name)) {
        return "jump-rope";
      }
      return "climbing-rope";
    case "weighted":
      // A household bottle stands in for a dumbbell; otherwise the weight is a
      // plate (held, on a belt or on the back). Strongman and odd kit are in
      // the overrides.
      return /\bbottle\b/.test(name) ? "dumbbell" : "weight-plate";
    default:
      throw new Error(`No equipment rule for upstream value: ${entry.equipment}`);
  }
}

const BENCH_MOVE =
  /\b(press|fly|flye|flyes|row|curl|crunch|sit[- ]?up|raise|extension|pullover)\b/;
const HANGING_MOVE =
  /\bpull[- ]?ups?\b|\bchin[- ]?ups?\b|\bhanging\b|\bmuscle[- ]?ups?\b|\btoes[- ]to[- ]bar\b|\bdead hang\b/;
const BAR_PRIMARIES: ReadonlySet<EquipmentSlug> = new Set<EquipmentSlug>([
  "bodyweight",
  "weight-plate",
  "resistance-band",
]);

function secondaryEquipment(
  entry: BundleEntry,
  name: string,
  primary: EquipmentSlug,
): EquipmentSlug[] {
  const needs = new Set(entry.needs ?? []);
  const found: EquipmentSlug[] = [];

  if (needs.has("bench") || /\bbench\b/.test(name)) {
    found.push(
      /\bincline\b/.test(name)
        ? "bench-incline"
        : /\bdecline\b/.test(name)
          ? "bench-decline"
          : "bench-flat",
    );
  } else if (/\bincline\b/.test(name) && BENCH_MOVE.test(name)) {
    found.push("bench-incline");
  } else if (/\bdecline\b/.test(name) && BENCH_MOVE.test(name)) {
    found.push("bench-decline");
  }

  if (
    needs.has("pull-up bar") ||
    (BAR_PRIMARIES.has(primary) && HANGING_MOVE.test(name))
  ) {
    found.push("pull-up-bar");
  }

  return found.filter((slug) => slug !== primary);
}

export function mapEquipment(entry: BundleEntry): {
  primary: EquipmentSlug;
  secondary: EquipmentSlug[];
} {
  const override = OVERRIDES.equipment[entry.id];
  if (override) {
    return {
      primary: override.primary,
      secondary: (override.secondary ?? []).filter((slug) => slug !== override.primary),
    };
  }

  const primary = ruleEquipment(entry, entry.name);
  return { primary, secondary: secondaryEquipment(entry, entry.name, primary) };
}

// ---------------------------------------------------------------------------
// Muscles
// ---------------------------------------------------------------------------

/** Upstream target → the broad group (`target`) and the specific muscle (`primary`). */
export const TARGET_MAP: Record<
  Exclude<TargetMuscle, "cardiovascular system">,
  { group: MuscleGroupSlug; primary: MuscleSlug | null }
> = {
  abs: { group: "abdominals", primary: "rectus-abdominis" },
  obliques: { group: "abdominals", primary: "obliques" },
  pectorals: { group: "chest", primary: "pectoralis-major" },
  "serratus anterior": { group: "chest", primary: "serratus-anterior" },
  biceps: { group: "biceps", primary: "biceps-brachii" },
  triceps: { group: "triceps", primary: "triceps-brachii" },
  forearms: { group: "forearms", primary: "brachioradialis" },
  "front delts": { group: "shoulders", primary: "anterior-deltoids" },
  "side delts": { group: "shoulders", primary: "lateral-deltoids" },
  "rear delts": { group: "shoulders", primary: "posterior-deltoids" },
  delts: { group: "shoulders", primary: null },
  lats: { group: "back", primary: "latissimus-dorsi" },
  "upper back": { group: "back", primary: "rhomboids" },
  spine: { group: "back", primary: "erector-spinae" },
  traps: { group: "trapezius", primary: "upper-trapezius" },
  "levator scapulae": { group: "trapezius", primary: "levator-scapulae" },
  glutes: { group: "glutes", primary: "gluteus-maximus" },
  abductors: { group: "abductors", primary: "gluteus-medius" },
  adductors: { group: "adductors", primary: "adductor-magnus" },
  quads: { group: "quadriceps", primary: "quadriceps-femoris" },
  hamstrings: { group: "hamstrings", primary: "biceps-femoris" },
  calves: { group: "calves", primary: "gastrocnemius" },
  shins: { group: "shins", primary: "tibialis-anterior" },
  "hip flexors": { group: "hip-flexors", primary: "iliopsoas" },
};

/**
 * Upstream secondary muscle → the muscle row it is filed under. A generic word
 * ("core", "shoulders", "grip muscles") names the broad group. `null` is a
 * reviewed decision that CycleFit has no row for it: the feet, the hands and
 * the neck's sternocleidomastoid carry no training load the body map draws.
 */
export const SECONDARY_MAP: Record<SecondaryMuscle, MuscleSlug | null> = {
  "front delts": "anterior-deltoids",
  "side delts": "lateral-deltoids",
  "rear delts": "posterior-deltoids",
  "rear deltoids": "posterior-deltoids",
  shoulders: "shoulders",
  deltoids: "shoulders",
  "rotator cuff": "infraspinatus",
  chest: "pectoralis-major",
  "upper chest": "pectoralis-major",
  triceps: "triceps-brachii",
  biceps: "biceps-brachii",
  brachialis: "brachialis",
  forearms: "forearms",
  wrists: "forearms",
  "wrist flexors": "flexor-carpi-radialis",
  "wrist extensors": "forearms",
  "grip muscles": "forearms",
  back: "back",
  "upper back": "rhomboids",
  lats: "latissimus-dorsi",
  "latissimus dorsi": "latissimus-dorsi",
  rhomboids: "rhomboids",
  trapezius: "trapezius",
  traps: "trapezius",
  "lower back": "erector-spinae",
  core: "abdominals",
  abdominals: "rectus-abdominis",
  obliques: "obliques",
  "lower abs": "rectus-abdominis",
  "hip flexors": "iliopsoas",
  glutes: "gluteus-maximus",
  quadriceps: "quadriceps-femoris",
  hamstrings: "biceps-femoris",
  adductors: "adductor-magnus",
  "inner thighs": "adductor-magnus",
  groin: "adductors",
  calves: "gastrocnemius",
  soleus: "soleus",
  shins: "tibialis-anterior",
  ankles: "tibialis-posterior",
  "ankle stabilizers": "tibialis-posterior",
  feet: null,
  hands: null,
  sternocleidomastoid: null,
};

/** The broad group a muscle row belongs to (itself, for a group row). */
export function groupOf(slug: MuscleSlug): MuscleGroupSlug {
  const parent: string | null = MUSCLE_VOCABULARY[slug].parent;
  return (parent ?? slug) as MuscleGroupSlug;
}

export function mapMuscles(entry: BundleEntry): CatalogRowSpec["muscles"] {
  const secondaries = entry.secondaryMuscles
    .map((value) => SECONDARY_MAP[value])
    .filter((slug): slug is MuscleSlug => slug !== null);

  let group: MuscleGroupSlug;
  let primary: MuscleSlug | null;

  if (entry.target === "cardiovascular system") {
    // Upstream files conditioning under the heart. The body map and the
    // increment rule need a muscle group, so the first working muscle named
    // stands in for it; every such entry names at least one.
    const first = secondaries[0];
    if (first === undefined) {
      throw new Error(`Entry ${entry.id} names no muscle to file it under`);
    }
    group = groupOf(first);
    primary = null;
  } else {
    ({ group, primary } = TARGET_MAP[entry.target]);
  }

  const muscles: CatalogRowSpec["muscles"] = [
    { slug: group, name: MUSCLE_VOCABULARY[group].name, role: "target" },
  ];
  const seen = new Set<MuscleSlug>([group]);

  if (primary !== null) {
    muscles.push({
      slug: primary,
      name: MUSCLE_VOCABULARY[primary].name,
      role: "primary",
    });
    seen.add(primary);
  }

  for (const slug of secondaries) {
    if (seen.has(slug)) continue;
    seen.add(slug);
    muscles.push({ slug, name: MUSCLE_VOCABULARY[slug].name, role: "secondary" });
  }

  return muscles;
}

// ---------------------------------------------------------------------------
// Logging type, assisted, side
// ---------------------------------------------------------------------------

/**
 * How a set of the entry is logged.
 *
 * In order: the reviewed overrides; a hold is timed (isometric); a distance
 * track is distance; a cardio machine, or a cardio-category entry on unloaded
 * kit (the body, a rope, a band), is cardio; unloaded body weight is
 * bodyweight; the rest is strength. Rep-based plyometrics therefore stay
 * bodyweight, and the timed drills among them are cardio by override.
 */
export function mapModality(
  entry: BundleEntry,
  primary: EquipmentSlug,
): CatalogModality {
  const override = OVERRIDES.modality[entry.id];
  if (override) return override.modality;

  if (entry.hold) return "isometric";
  if (entry.track === "distance") return "distance";
  if (CARDIO_EQUIPMENT.has(primary)) return "cardio";
  if (entry.category === "cardio" && !LOADED_EQUIPMENT.has(primary)) return "cardio";
  if (primary === "bodyweight") return "bodyweight";
  return "strength";
}

/** The workbook's rule (migration 0034): a band- or machine-assisted name. */
const ASSISTED_NAME = /\b(superband|band|machine) assisted\b/;
const ASSISTED_PRIMARIES: ReadonlySet<EquipmentSlug> = new Set<EquipmentSlug>([
  "resistance-band",
  "bodyweight",
  "machine",
]);

/**
 * Whether a set records the help rather than a load (`exercises.assisted`).
 *
 * Upstream's own flag, an assisted pull-up or dip machine, or the workbook's
 * band- or machine-assisted name on band, machine or body-weight work. Partner,
 * towel, wall and box help cannot be measured and stays plain, and a band that
 * helps a barbell lift does not turn the bar into help. Only strength and
 * bodyweight work can be assisted.
 */
export function mapAssisted(
  entry: BundleEntry,
  primary: EquipmentSlug,
  modality: CatalogModality,
): boolean {
  if (modality !== "strength" && modality !== "bodyweight") return false;
  if (entry.assisted) return true;
  if (entry.machineKind === "assisted-pullup") return true;
  return ASSISTED_PRIMARIES.has(primary) && ASSISTED_NAME.test(entry.name);
}

/**
 * One limb at a time: upstream's `side` flag, or a name that says so. Lunges,
 * split squats, step-ups and pistols count, as the workbook filed them.
 */
const UNILATERAL_NAME =
  /\b(single|one)[- ]?(arm|arms|leg|legs|hand|handed|side|sided|knee)\b|\balternat(e|ing)\b|\bunilateral\b|\blunges?\b|\bsplit squats?\b|\bstep[- ]?ups?\b|\bpistol\b|\bbulgarian\b/;

export function mapLaterality(entry: BundleEntry): CatalogRowSpec["laterality"] {
  return entry.side || UNILATERAL_NAME.test(entry.name) ? "unilateral" : "bilateral";
}

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

type PatternContext = {
  entry: BundleEntry;
  name: string;
  primary: EquipmentSlug;
  modality: CatalogModality;
  loaded: boolean;
};

type PatternRule = {
  slug: PatternSlug;
  name?: RegExp;
  targets?: readonly TargetMuscle[];
  when?: (context: PatternContext) => boolean;
};

const LEG_TARGETS: readonly TargetMuscle[] = [
  "quads",
  "glutes",
  "hamstrings",
  "calves",
  "adductors",
  "abductors",
  "cardiovascular system",
];

/**
 * Name rules, most specific first. The first match is rank 1. They read the
 * lowercase upstream name, plus the target where a word is ambiguous (a
 * kickback is glutes or triceps, a curl is biceps or hamstrings).
 */
const NAME_RULES: readonly PatternRule[] = [
  { slug: "other", targets: ["levator scapulae"] },
  {
    slug: "loaded-carry",
    name: /\bcarry\b|\bcarries\b|\bfarmer'?s?\b|\bwaiter'?s? walk\b|\bsuitcase walk\b|\byoke\b/,
  },
  // Sled pushes, drags and pulls over a distance.
  {
    slug: "loaded-carry",
    when: ({ entry, loaded }) => entry.track === "distance" && loaded,
  },
  // "Clean grip" and "snatch grip" name a hand position, not the lift.
  { slug: "hip-hinge", name: /\b(clean|snatch)\b(?![- ]grip)/ },
  { slug: "vertical-push", name: /\bjerk\b|\bpush press\b/ },
  { slug: "knee-dominant", name: /\bthrusters?\b/ },
  {
    slug: "knee-flexion",
    name: /\b(leg|hamstring|ham) curls?\b|\bnordic\b|\bglute[- ]ham raises?\b|\binverse leg curl\b|\bnatural leg curl\b/,
  },
  { slug: "knee-flexion", name: /\bcurls?\b/, targets: ["hamstrings"] },
  // An arm curl paired with a lunge or a swing is still filed as the curl.
  { slug: "elbow-flexion", name: /\bcurls?\b/, targets: ["biceps"] },
  { slug: "ankle-dorsiflexion", targets: ["shins"] },
  { slug: "ankle-dorsiflexion", name: /\btibialis\b|\bdorsiflexion\b/ },
  {
    slug: "ankle-plantar-flexion",
    name: /\bcalf\b|\bcalves\b|\bheel raises?\b|\bplantar/,
  },
  {
    slug: "hip-abduction",
    targets: LEG_TARGETS,
    name: /\babduct|\bclams?\b|\bclam ?shells?\b|\bfire hydrants?\b|\bmonster walk|\bband walk|\blateral walk|\bside[- ]lying (leg|hip) (raise|lift)|\b(lateral|side) leg (raise|lift)/,
  },
  {
    slug: "hip-adduction",
    name: /\badduct|\bcopenhagen\b|\binner thigh/,
    targets: LEG_TARGETS,
  },
  { slug: "hip-extension", name: /\breverse hyper/ },
  // Before the bridges: a side bridge is a side plank.
  { slug: "anti-lateral-flexion", name: /\bside (plank|bridge)s?\b/ },
  // The squats that sit back into the hips: low-bar, box, sumo and the ones
  // upstream names glute-dominant. The workbook filed its low-bar squats here.
  {
    slug: "hip-dominant",
    name: /\blow[- ]bar (back )?squat\b|\bbox squat\b|\bsumo (air |chair )?squat\b|\bglute dominant\b/,
    targets: LEG_TARGETS,
    when: ({ name }) => !/\bjump\b|\blunges?\b|\bsingle leg\b/.test(name),
  },
  {
    slug: "hip-hinge",
    name: /\bdeadlifts?\b|\brdl\b|\bgood ?mornings?\b|\bswings?\b|\bhyperextensions?\b|\bback extensions?\b|\bpull[- ]?throughs?\b|\brack pulls?\b|\bstiff[- ]leg|\bhip hinge\b|\bjefferson\b/,
  },
  {
    slug: "hip-extension",
    name: /\bhip thrusts?\b|\bbridges?\b|\bdonkey kicks?\b|\bfrog pumps?\b|\bglute kick|\bhip extensions?\b|\bglute (machine|press|squeeze)\b|\bkas glute\b/,
  },
  {
    slug: "hip-extension",
    name: /\bkick ?backs?\b/,
    targets: ["glutes", "hamstrings"],
  },
  // A squat or lunge word on core, arm or back work names the stance of a
  // different movement ("split stance pallof press", "squat row"); the later
  // rules or the target file those.
  {
    slug: "knee-dominant",
    targets: LEG_TARGETS,
    name: /\bsquats?\b|\blunges?\b|\bstep[- ]?ups?\b|\bleg press\b|\bhack\b|\bpistol\b|\bsissy\b|\bwall sit\b|\bsit \(wall\)|\bleg extensions?\b|\bknee extensions?\b|\bskater\b|\bcossack\b|\bsplit\b|\bbulgarian\b/,
  },
  { slug: "scapular-elevation", name: /\bshrugs?\b/ },
  { slug: "shoulder-abduction", name: /\bupright rows?\b|\bhigh pull\b/ },
  {
    slug: "shoulder-external-rotation",
    name: /\bface pulls?\b|\bexternal (shoulder )?rotation\b|\bcuban\b|\bno money\b/,
  },
  { slug: "shoulder-internal-rotation", name: /\binternal (shoulder )?rotation\b/ },
  {
    slug: "horizontal-pull",
    name: /\b(reverse|rear[- ]delt|rear) (fly|flye|flyes|flys|raise|raises|lateral raise)\b|\bpull[- ]?aparts?\b|\brear delt/,
  },
  {
    slug: "vertical-pull",
    name: /\bpull[- ]?ups?\b|\bchin[- ]?ups?\b|\bpull[- ]?downs?\b|\bmuscle[- ]?ups?\b|\blat pull|\brope climb\b|\bclimb\b|\bpullovers?\b/,
  },
  { slug: "horizontal-pull", name: /\brows?\b|\browing\b|\bt-bar\b|\bseal row\b/ },
  {
    slug: "horizontal-adduction",
    name: /\bfly\b|\bflyes?\b|\bflys\b|\bpec deck\b|\bcross[- ]?overs?\b|\bsvend\b|\bchest squeeze\b/,
  },
  {
    slug: "vertical-push",
    name: /\b(overhead|shoulder|military|arnold|z|bradford|viking|pike|landmine) press\b|\bbehind[- ]the[- ]neck press\b|\bpike push|\bhandstand push/,
  },
  {
    slug: "horizontal-push",
    name: /\bbench press\b|\bchest press\b|\bfloor press\b|\bpush[- ]?ups?\b|\bpress[- ]?ups?\b|\bguillotine\b|\bsqueeze press\b/,
  },
  { slug: "horizontal-push", name: /\bdips?\b/, targets: ["pectorals"] },
  {
    slug: "elbow-extension",
    name: /\bdips?\b|\btriceps?\b|\bpush ?downs?\b|\bskull ?crushers?\b|\bkick ?backs?\b|\bfrench press\b|\bjm press\b|\btate press\b/,
  },
  {
    slug: "shoulder-abduction",
    name: /\blateral raises?\b|\bside raises?\b|\b(y|w|t|l)[- ]raises?\b|\blu raises?\b|\bscaption\b/,
  },
  { slug: "shoulder-flexion", name: /\bfront (\w+ )?raises?\b|\bplate raises?\b/ },
  { slug: "wrist-extension", name: /\breverse wrist curls?\b|\bwrist extension/ },
  {
    slug: "wrist-flexion",
    name: /\bwrist curls?\b|\bwrist roller\b|\bwrist flexion\b|\bgripper\b|\bhand (spring|squeeze|gripper)\b|\bfinger curls?\b|\bplate pinch\b/,
  },
  { slug: "elbow-flexion", name: /\bcurls?\b/ },
  {
    slug: "anti-lateral-flexion",
    name: /\bside plank\b|\bside bridge\b|\blateral side plank\b|\bsuitcase\b/,
  },
  { slug: "anti-rotational", name: /\bpallof\b|\banti[- ]rotation\b/ },
  {
    slug: "anti-extension",
    name: /\bplanks?\b|\broll[- ]?outs?\b|\brollerout\b|\bab wheel\b|\bab roller\b|\bdead ?bugs?\b|\bbody saw\b|\bhollow\b|\bbird ?dog\b|\bmountain climbers?\b|\bwalk ?outs?\b|\binchworm\b/,
  },
  { slug: "lateral-flexion", name: /\bside bends?\b/ },
  {
    slug: "rotational",
    name: /\btwists?\b|\btwisting\b|\bwood ?chops?\b|\bchops?\b|\brussian\b|\brotations?\b|\bwindmills?\b|\brainbow\b|\bbicycle crunch\b|\boblique/,
  },
  {
    slug: "spinal-flexion",
    name: /\bcrunch(es)?\b|\bsit[- ]?ups?\b|\bv[- ]?ups?\b|\bjack ?knife\b|\btoe touch|\btoes[- ]to[- ]bar\b|\bleg raises?\b|\bknee raises?\b|\bknee tucks?\b|\bleg lifts?\b|\bflutter\b|\bscissors?\b|\bcurl[- ]?ups?\b|\broll[- ]?ups?\b/,
  },
  // Walks that train one muscle: band side walks for the hip, toe walks for the calf.
  { slug: "hip-abduction", name: /\bwalk|\bstep|\bshuffle/, targets: ["abductors"] },
  { slug: "ankle-plantar-flexion", name: /\bwalk/, targets: ["calves"] },
  {
    slug: "locomotion",
    name: /\bcrawl\b|\bsprint|\brun\b|\brunning\b|\bjog|\bwalk(ing)?\b|\bskip|\bshuffle\b|\bmarch/,
    when: ({ loaded }) => !loaded,
  },
  {
    slug: "knee-dominant",
    name: /\bjump|\bhops?\b|\bbound|\bleap/,
    targets: LEG_TARGETS,
  },
];

/** The pattern a target implies when no name rule speaks. */
const TARGET_PATTERN: Record<TargetMuscle, PatternSlug> = {
  abs: "spinal-flexion",
  obliques: "rotational",
  pectorals: "horizontal-push",
  "serratus anterior": "horizontal-push",
  biceps: "elbow-flexion",
  triceps: "elbow-extension",
  forearms: "wrist-flexion",
  "front delts": "vertical-push",
  delts: "vertical-push",
  "side delts": "shoulder-abduction",
  "rear delts": "horizontal-pull",
  lats: "vertical-pull",
  "upper back": "horizontal-pull",
  spine: "hip-hinge",
  traps: "scapular-elevation",
  "levator scapulae": "other",
  glutes: "hip-extension",
  abductors: "hip-abduction",
  adductors: "hip-adduction",
  quads: "knee-dominant",
  hamstrings: "hip-hinge",
  calves: "ankle-plantar-flexion",
  shins: "ankle-dorsiflexion",
  "hip flexors": "hip-flexion",
  "cardiovascular system": "locomotion",
};

/** A held plank stays core work; any other hold is filed as a hold first. */
const HOLD_KEEPS: ReadonlySet<PatternSlug> = new Set<PatternSlug>([
  "anti-extension",
  "anti-lateral-flexion",
]);

/** Words that join two movements in one name: "squat to press", "lunge with curl". */
const COMBINATION = /\s(to|and|with|into|plus|\+)\s|\bcomplex\b/;

function firstRule(context: PatternContext, text: string): PatternSlug | null {
  for (const rule of NAME_RULES) {
    if (rule.targets && !rule.targets.includes(context.entry.target)) continue;
    if (rule.name && !rule.name.test(text)) continue;
    if (rule.when && !rule.when(context)) continue;
    if (!rule.name && !rule.targets && !rule.when) continue;
    return rule.slug;
  }
  return null;
}

/**
 * Rank 1 and an optional rank 2. Overrides win. Cardio is locomotion, as the
 * built-in cardio rows are. A hold is an isometric hold unless it is a plank.
 * Otherwise the first name rule, then the target. Rank 2 is the second half of
 * a combined name when it reads as a different movement, or the movement a
 * hold freezes.
 */
export function mapPatterns(
  entry: BundleEntry,
  primary: EquipmentSlug,
  modality: CatalogModality,
): PatternSlug[] {
  const override = OVERRIDES.patterns[entry.id];
  if (override) return [...override.patterns];

  if (modality === "cardio") return ["locomotion"];

  const context: PatternContext = {
    entry,
    name: entry.name,
    primary,
    modality,
    loaded: LOADED_EQUIPMENT.has(primary),
  };
  const byName = firstRule(context, entry.name);

  if (entry.hold && (byName === null || !HOLD_KEEPS.has(byName))) {
    return byName === null || byName === "isometric-hold"
      ? ["isometric-hold"]
      : ["isometric-hold", byName];
  }

  const rank1 = byName ?? TARGET_PATTERN[entry.target];
  const join = COMBINATION.exec(entry.name);
  if (join === null) return [rank1];

  const second = firstRule(context, entry.name.slice(join.index + join[0].length));
  return second !== null && second !== rank1 ? [rank1, second] : [rank1];
}

// ---------------------------------------------------------------------------
// Mechanics and difficulty
// ---------------------------------------------------------------------------

/** Single-joint patterns, beside the arms bucket. */
const ISOLATION_PATTERNS: ReadonlySet<PatternSlug> = new Set<PatternSlug>([
  "horizontal-adduction",
  "shoulder-abduction",
  "shoulder-flexion",
  "scapular-elevation",
  "knee-flexion",
  "ankle-plantar-flexion",
  "ankle-dorsiflexion",
  "wrist-flexion",
  "wrist-extension",
]);

/** Names that move one joint whatever pattern they sit under: raises, flies, pullovers. */
const SINGLE_JOINT_NAME =
  /\b(leg|knee) extensions?\b|\braises?\b|\bfly\b|\bflyes?\b|\bflys\b|\bpull[- ]?aparts?\b|\bpullovers?\b|\bstraight[- ]arm\b/;

export function mapMechanics(
  entry: BundleEntry,
  rank1: PatternSlug,
): "compound" | "isolation" {
  if (bucketFor(rank1) === "arms" || ISOLATION_PATTERNS.has(rank1)) return "isolation";
  if (SINGLE_JOINT_NAME.test(entry.name)) return "isolation";
  return "compound";
}

/** Skills no lifter meets early. */
const ADVANCED_SKILL =
  /\bplanche\b|\bfront lever\b|\bback lever\b|\bhuman flag\b|\bflag\b|\biron cross\b|\bmaltese\b|\bdragon flag\b|\bone[- ]arm (pull|chin)|\bone hand pull/;
/** Calisthenics skills and full-body-weight pulls and dips: never a beginner's first pick. */
const INTERMEDIATE_SKILL =
  /\bmuscle[- ]?ups?\b|\bpistol\b|\bhandstand\b|\bl[- ]sit\b|\bpull[- ]?ups?\b|\bchin[- ]?ups?\b|(?<!\bhip )\bdips?\b|\bnordic\b/;
/** Help or a partial range makes a pull or dip a beginner's version of it. */
const EASED = /\bassisted\b|\bnegative\b|\beccentric\b|\bbench dips?\b|\bkneeling\b/;
const BARBELL_FAMILY: ReadonlySet<BundleEquipment> = new Set<BundleEquipment>([
  "barbell",
  "olympic barbell",
  "trap bar",
]);

/**
 * Never null. Overrides win. Olympic lifts and loaded plyometrics are advanced,
 * and so are the elite skills (planche, levers, flags, one-arm pulls). Other
 * plyometrics, the calisthenics skills, full-body-weight pulls and dips,
 * weighted calisthenics and compound barbell lifts are intermediate. Machine,
 * cable, band, dumbbell and simple body-weight work is beginner.
 */
export function mapDifficulty(
  entry: BundleEntry,
  primary: EquipmentSlug,
  mechanics: "compound" | "isolation",
  assisted: boolean,
): CatalogDifficulty {
  const override = OVERRIDES.difficulty[entry.id];
  if (override) return override.difficulty;

  const loaded = LOADED_EQUIPMENT.has(primary);
  if (entry.category === "olympic") return "advanced";
  // A medicine ball throw is the gentle end of loaded jumping work.
  if (entry.category === "plyometrics" && loaded && primary !== "medicine-ball") {
    return "advanced";
  }
  if (entry.category === "plyometrics" && loaded) return "intermediate";
  if (ADVANCED_SKILL.test(entry.name)) return "advanced";
  if (entry.category === "plyometrics") return "intermediate";
  if (!assisted && INTERMEDIATE_SKILL.test(entry.name) && !EASED.test(entry.name)) {
    return "intermediate";
  }
  if (entry.equipment === "weighted" && entry.category === "calisthenics") {
    return "intermediate";
  }
  if (BARBELL_FAMILY.has(entry.equipment) && mechanics === "compound") {
    return "intermediate";
  }
  return "beginner";
}

// ---------------------------------------------------------------------------
// Library facets
// ---------------------------------------------------------------------------

/** The library's Category facet, in the spellings the catalog already uses. */
export const CATEGORY_LABELS: Record<BundleCategory, string> = {
  strength: "Strength",
  calisthenics: "Calisthenics",
  isometric: "Isometric",
  plyometrics: "Plyometric",
  cardio: "Cardio",
  olympic: "Olympic Weightlifting",
};

/** The library's Region facet: the workbook's four body regions. */
export const BODY_REGION_LABELS: Record<BodyPart, string> = {
  chest: "Upper Body",
  back: "Upper Body",
  shoulders: "Upper Body",
  "upper arms": "Upper Body",
  "lower arms": "Upper Body",
  neck: "Upper Body",
  "upper legs": "Lower Body",
  "lower legs": "Lower Body",
  waist: "Core",
  "full body": "Full Body",
  cardio: "Full Body",
};

// ---------------------------------------------------------------------------
// The whole row
// ---------------------------------------------------------------------------

/**
 * One bundle entry as the catalog row and joins the importer writes.
 * `sourceVersion` is the bundle header's commit.
 */
export function toCatalogRow(
  entry: BundleEntry,
  sourceVersion: string,
): CatalogRowSpec {
  const equipment = mapEquipment(entry);
  const modality = mapModality(entry, equipment.primary);
  const assisted = mapAssisted(entry, equipment.primary, modality);
  const patterns = mapPatterns(entry, equipment.primary, modality);
  const rank1 = patterns[0];
  if (rank1 === undefined) throw new Error(`Entry ${entry.id} has no pattern`);
  const mechanics = mapMechanics(entry, rank1);
  const name = titleCase(OVERRIDES.names[entry.id]?.name ?? entry.name);
  const exercisedb = entry.textSource === "exercisedb";

  return {
    name,
    slugStem: slugify(name),
    description: entry.description === "" ? null : entry.description,
    instructions: joinInstructions(entry.instructions),
    modality,
    laterality: mapLaterality(entry),
    assisted,
    difficulty: mapDifficulty(entry, equipment.primary, mechanics, assisted),
    mechanics,
    category: CATEGORY_LABELS[entry.category],
    bodyRegion: BODY_REGION_LABELS[entry.bodyPart],
    equipment: [
      {
        slug: equipment.primary,
        name: EQUIPMENT_VOCABULARY[equipment.primary].name,
        role: "primary",
      },
      ...equipment.secondary.map((slug) => ({
        slug,
        name: EQUIPMENT_VOCABULARY[slug].name,
        role: "secondary" as const,
      })),
    ],
    muscles: mapMuscles(entry),
    patterns: patterns.map((slug, index) => ({
      slug,
      name: PATTERN_VOCABULARY[slug],
      rank: index === 0 ? 1 : 2,
    })),
    provenance: {
      sourceName: OPENGYM_SOURCE.name,
      sourceVersion,
      externalSourceId: entry.id,
      license: exercisedb ? EXERCISEDB_LICENSE : OPENGYM_SOURCE.license,
      attribution: exercisedb ? EXERCISEDB_ATTRIBUTION : OPENGYM_SOURCE.attribution,
    },
  };
}
