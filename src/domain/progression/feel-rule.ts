import { FEEL_TAPS_SINCE, feelOf, rirOf, type Feel } from "./effort";
import type { HistorySession } from "./from-cyclefit";
import {
  configTarget,
  doubleHoldReps,
  isPerformed,
  readSession,
  snap,
  stepOf,
  type Prescription,
  type PrescriptionInput,
  type RepsSession,
} from "./next-prescription";
import { modeOf } from "./policies";

/**
 * How the last set felt, on top of what the engine already decided.
 *
 * The engine raises the weight whenever every rep was hit. A set that was hit
 * but felt Hard is a different thing from one that was hit easily, and the
 * person who tapped Hard has said so; this rule is where that is listened to.
 * It only ever makes the engine's "up" more cautious — never more eager:
 *
 *   every rep + Hard                                → keep the weight
 *   that twice running, at the same weight          → one step down
 *   Right, Easy, no tap, or anything but "up"       → the engine's answer
 *
 * Misses, stall countdowns, deloads, pain and ungradable history are the
 * engine's and the pain rule's, untouched.
 */

/** Said instead of the engine's reason when a Hard last set holds the weight. */
export const FEEL_HOLD_WHY =
  "Your last set felt hard — same weight until it feels right.";

/**
 * The template for the drop; `{0}` is the step and `{1}` the unit. Matched by
 * identity in the review, like `PAIN_HOLD_WHY`, so keep the one string.
 */
export const FEEL_DROP_WHY = "Hard two workouts running — down {0} {1}.";

type Performed = {
  session: ReturnType<typeof readSession>;
  feel: Feel | null;
};

/**
 * The feeling a workout ended on: the rating of its highest-numbered working
 * set that was ticked and rated. A one-sided set has a row per side; the harder
 * side speaks for it. Warm-ups never speak. A workout that started before the
 * taps existed has no feeling — its stored effort was prefilled by the old
 * logger.
 */
export function endingFeel(session: HistorySession | undefined): Feel | null {
  if (!session) return null;
  const since = Date.parse(FEEL_TAPS_SINCE);
  const started = Date.parse(session.performedAt);
  if (!(started >= since)) return null;

  const hardest = new Map<number, number>();
  for (const row of session.sets) {
    if (row.isWarmup || !row.completed || row.setNumber <= 0) continue;
    const rir = rirOf(row);
    if (rir == null) continue;
    const seen = hardest.get(row.setNumber);
    hardest.set(row.setNumber, seen === undefined ? rir : Math.min(seen, rir));
  }
  if (hardest.size === 0) return null;
  const last = Math.max(...hardest.keys());
  return feelOf({ rir: hardest.get(last)! });
}

/**
 * `base` — the engine's answer — adjusted for how the last workout felt.
 *
 * `history` is the same sessions, in the same order, that `input.entries` was
 * built from; the engine's entries carry no effort, so the two are walked
 * together. "Performed" and "every rep hit" are the engine's own tests, not
 * re-derived here.
 */
export function applyFeel(
  base: Prescription,
  input: PrescriptionInput,
  history: readonly HistorySession[],
): Prescription {
  if (base.kind !== "up") return base;
  if (base.policy !== "linear" && base.policy !== "double") return base;

  const { config } = input;
  const mode = modeOf(config);
  if (mode !== "reps" || config.repsOnly) return base;

  const unit = input.unit ?? "kg";
  const fallback = configTarget(config);
  const performed: Performed[] = [];
  input.entries.forEach((entry, index) => {
    if (!isPerformed(entry)) return;
    const session = readSession(entry, fallback);
    if (session.mode !== mode) return;
    performed.push({ session, feel: endingFeel(history[index]) });
  });

  const last = performed.at(-1);
  if (!last || last.session.mode !== "reps") return base;
  const lastSession: RepsSession = last.session;
  if (!lastSession.ok || lastSession.weight <= 0) return base;
  if (last.feel !== "hard") return base;

  const step = stepOf(config, unit, mode);
  const reps =
    base.policy === "double" ? doubleHoldReps(config, lastSession) : undefined;

  const before = performed.at(-2);
  const hardTwice =
    before !== undefined &&
    before.feel === "hard" &&
    before.session.ok &&
    Math.abs(before.session.weight - lastSession.weight) < step / 2;

  if (hardTwice && lastSession.weight > step) {
    const lower = Math.max(step, snap(lastSession.weight - step, step));
    if (lower < lastSession.weight) {
      return {
        policy: base.policy,
        kind: "deload",
        weight: lower,
        reps,
        why: [FEEL_DROP_WHY, step, unit],
      };
    }
  }

  return {
    policy: base.policy,
    kind: "hold",
    weight: lastSession.weight,
    reps,
    why: [FEEL_HOLD_WHY],
  };
}
