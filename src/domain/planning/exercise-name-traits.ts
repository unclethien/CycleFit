/**
 * What an exercise's name says about it that its columns do not.
 *
 * The catalog files a flat bench press, an incline press and a decline press
 * under the same movement pattern, and has no column for the bench angle or
 * the grip. A PT-style day needs both — overall chest, then upper, then lower —
 * so they are read from the name, which in the workbook spells them out
 * consistently ("Barbell Incline Bench Press", "Double Cable Low to High Chest
 * Fly", "Barbell Close Grip Bench Press"). The same goes for the hinge and the
 * knee lift: a sumo deadlift, a Romanian deadlift, a back squat and a split
 * squat share a pattern each and differ only in what the name says.
 *
 * The candidate pool reads these to spread its picks, and the template reads
 * them to fill variant-specific slots, so both answer the question the same way.
 */

export type BenchAngle = "flat" | "incline" | "decline";

/**
 * The angle a press or fly works the chest from.
 *
 * A low-to-high cable fly travels the line an incline press does, and a
 * high-to-low one the decline line, so each reads as that angle.
 */
export function benchAngleOf(name: string): BenchAngle {
  const lower = name.toLowerCase();
  if (/\bincline\b|\blow to high\b/.test(lower)) return "incline";
  if (/\bdecline\b|\bhigh to low\b/.test(lower)) return "decline";
  return "flat";
}

/**
 * A close-grip press shifts the work toward the triceps and inner chest. The
 * catalog spells it with a space or a hyphen ("Barbell Close-Grip Bench Press").
 */
export function isCloseGrip(name: string): boolean {
  return /\bclose[- ]grip\b/i.test(name);
}

/**
 * Which hinge a lift is, as a trainer would name it.
 *
 * The catalog files every deadlift, the cleans and snatches and the swings
 * under one `hip-hinge` pattern, but a sumo deadlift, a conventional deadlift,
 * a Romanian deadlift and a rack pull load the body differently and a PT sheet
 * writes them as different lines. `other-deadlift` is the rest of the deadlift
 * family (deficit, halting, snatch grip, suitcase); `other` is everything that
 * is not a deadlift at all.
 */
export type HingeStyle =
  "sumo" | "romanian" | "rack-pull" | "conventional" | "other-deadlift" | "other";

/**
 * A deadlift named only for its equipment ("Barbell Deadlift", "Trap Bar
 * Deadlift"): the plain pull from the floor, which is the conventional
 * deadlift with the word left off.
 */
const PLAIN_DEADLIFT =
  /^(?:(?:double|barbell|dumbbell|kettlebell|trap bar|hex bar|smith machine|smith|lever|machine|cable|landmine|band)\s+)*deadlift$/;

/**
 * The Romanian family by name: a Romanian deadlift or RDL, and the stiff- or
 * straight-legged deadlift, which is the same hinge with the knees held
 * straighter. The catalog writes it "Stiff Leg", "Stiff Legged" and "Straight
 * Leg", so each spelling reads the same.
 */
const ROMANIAN_WORDS = /\b(?:romanian|stiff[- ]leg(?:ged)?|straight[- ]legs?)\b/;

/**
 * A hinge chained to another lift — "Romanian Deadlift to Squat", "RDL and
 * Bent Over Row", "Deadlift with Biceps Curl" — is a complex, not the hinge a
 * PT sheet writes on its own line. The other lift is named after the hinge.
 */
const CHAINED_LIFT =
  /\b(?:deadlift|rdl)\b.*\b(?:row|shrug|squat|curl|press|lunge|clean|snatch)\b/;

/**
 * The hinge a name describes. A block pull is a rack pull from a different
 * height, and a single-leg or staggered Romanian is still the Romanian family,
 * so each reads as the lift it is a version of.
 */
export function hingeStyleOf(name: string): HingeStyle {
  const lower = name.toLowerCase();
  // A sumo deadlift high pull ends at the chin: a pull, not a deadlift. An
  // "RDL stretch" is a hamstring stretch in the shape of one.
  if (/\b(?:high pull|stretch)\b/.test(lower) || CHAINED_LIFT.test(lower)) {
    return "other";
  }
  if (/\b(?:rack pull|block pull)\b/.test(lower)) return "rack-pull";
  // Before sumo: a sumo Romanian deadlift is a Romanian taken from a wide stance.
  if (
    /\brdl\b/.test(lower) ||
    (ROMANIAN_WORDS.test(lower) && /\bdeadlift\b/.test(lower))
  ) {
    return "romanian";
  }
  if (/\bsumo\b/.test(lower) && /\bdeadlift\b/.test(lower)) return "sumo";
  if (/\bconventional deadlift\b/.test(lower) || PLAIN_DEADLIFT.test(lower)) {
    return "conventional";
  }
  return /\bdeadlift\b/.test(lower) ? "other-deadlift" : "other";
}

/**
 * Which knee-dominant lift a name describes: a bilateral squat, a split squat
 * (Bulgarian included), a lunge or step-up, or something else.
 */
export type KneeStyle = "squat" | "split-squat" | "lunge-or-step-up" | "other";

/**
 * Words that take a squat out of the bilateral family: a single leg carries
 * the load, the lift is a plyometric, or it is a balance or heel-elevated
 * drill rather than the squat a day opens on. A squat that is also a clean,
 * snatch or press is a complex, not a squat.
 */
const NOT_A_BILATERAL_SQUAT =
  /\b(?:single leg|pistol|shrimp|skater|cossack|lateral|curtsy|hawaiian|dragon|cyclist|sissy|toe balance|clean|snatch|jerk|thruster|press)\b/;

/** A jump or hop is power work, whatever shape of lunge or squat it wears. */
const IS_PLYOMETRIC = /\b(?:jump|hop)\b/;

/**
 * The knee-dominant lift a name describes. A squat is bilateral by default —
 * back, front, goblet, overhead — and every named single-leg or plyometric
 * version reads as something else.
 */
export function kneeStyleOf(name: string): KneeStyle {
  const lower = name.toLowerCase();
  if (IS_PLYOMETRIC.test(lower)) return "other";
  if (/\bsplit squat\b/.test(lower)) return "split-squat";
  if (/\b(?:lunge|step[ -]up)\b/.test(lower)) return "lunge-or-step-up";
  if (/\bsquat\b/.test(lower) && !NOT_A_BILATERAL_SQUAT.test(lower)) return "squat";
  return "other";
}

/**
 * Words that mark a variation of a lift rather than the lift.
 *
 * A taste call, kept short and argued for here: each of these names a harder
 * or fussier version of something plainer that the catalog also holds — an
 * alternating press, a bottoms-up kettlebell grip, a seesaw or top-down tempo,
 * a single-limb or offset loading. They are good exercises; they are not where
 * a training day starts, and a pool of twelve full of them has no room left for
 * the plain bench press.
 *
 * The openGym catalog adds two kinds the workbook never had. It records some
 * lifts more than once — a numbered version, a camera angle, a form check, a
 * demonstrator — and it has household stand-ins for gym kit: a bottle for a
 * dumbbell, a towel, a table, a chair or a bed sheet for a cable, a bar or a
 * bench. Both are
 * second choices to the lift they copy.
 */
const VARIATION_MARKERS = [
  // The workbook wrote "alternating"; the openGym catalog writes "alternate".
  /\balternat(?:e|ing)\b/i,
  /\bbottoms up\b/i,
  /\bseesaw\b/i,
  /\btop down\b/i,
  /\b(?:single|one) arm\b/i,
  /\b(?:single|one)[- ]leg(?:ged)?\b/i,
  /\boffset\b/i,
  /\bpulse\b/i,
  /\bv\. ?\d+\b|\bversion \d+\b|\b(?:pov|view|form check)\b|\((?:male|female|left|right)\)/i,
  /\b(?:bottle|towel|under table|bed ?sheet|on (?:a )?chair)\b/i,
] as const;

/** How many variation markers a name carries: zero for the plain lift. */
export function variationPenalty(name: string): number {
  return VARIATION_MARKERS.filter((marker) => marker.test(name)).length;
}

/**
 * How many words a name has. Among lifts that are equally plain, the shorter
 * name is the more canonical one: "Dumbbell Bench Press" before "Dumbbell
 * Lying Hammer Press" or "Band Alternate Incline Chest Press with Twist".
 */
export function wordCount(name: string): number {
  return name.split(/\s+/).filter((word) => word.length > 0).length;
}

/**
 * A chest press a trainer would write on a push day: a bench, chest, floor,
 * incline or decline press, on a barbell, dumbbells, a machine or a cable. A dip or a push-up
 * works the chest too, and is what a slot falls back to without one.
 */
export function isChestPress(name: string): boolean {
  return /\b(?:bench|chest|floor|incline|decline) press\b/i.test(name);
}

/**
 * A row: the horizontal pull a back day is built on. An upright row is
 * shoulder work, a rear-delt row the rear shoulder, and a renegade row a plank
 * with a row in it.
 */
export function isRow(name: string): boolean {
  const lower = name.toLowerCase();
  return /\brows?\b/.test(lower) && !/\b(?:upright|rear delt|renegade)\b/.test(lower);
}

/**
 * A vertical pull a trainer would write on a back day: a pulldown, a pull-up or
 * a chin-up. A pullover works the lats too, through the shoulder rather than
 * the elbow, and is not the day's vertical pull.
 */
export function isVerticalPull(name: string): boolean {
  return /\b(?:pull[- ]?downs?|pull[- ]?ups?|chin[- ]?ups?|chins?)\b/i.test(name);
}

/**
 * A shoulder press a trainer would write on a sheet: the overhead or shoulder
 * press, seated or standing. A push press or a jerk is a leg-driven power
 * lift, and a Z or Sots press is a mobility drill, so none of them reads as the
 * day's shoulder work.
 */
export function isShoulderPress(name: string): boolean {
  const lower = name.toLowerCase();
  if (/\b(?:push press|jerk|thruster|clean|snatch|z press|sots press)\b/.test(lower)) {
    return false;
  }
  return /\b(?:overhead press|shoulder press|military press|arnold press)\b/.test(
    lower,
  );
}

/** A shrug, the trap work a pull day writes down. */
export function isShrug(name: string): boolean {
  return /\bshrug\b/i.test(name);
}

/**
 * A lateral raise, the isolation a shoulder day finishes on. A prone or rear
 * lateral raise works the rear delt instead.
 */
export function isLateralRaise(name: string): boolean {
  const lower = name.toLowerCase();
  return /\blateral raises?\b/.test(lower) && !/\b(?:prone|powell|rear)\b/.test(lower);
}

/**
 * A lift named for a setup that makes a plain session fussy: a variation
 * marker, a half- or tall-kneeling stance, a clean or a handstand. Such a lift
 * is a fine exercise and the wrong answer for a slot a plain one can fill.
 */
export function isFussyLift(name: string): boolean {
  return (
    variationPenalty(name) > 0 ||
    /\b(?:clean to|half kneeling|tall kneeling|handstand|prone)\b/i.test(name)
  );
}
