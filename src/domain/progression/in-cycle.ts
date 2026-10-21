import {
  BODYWEIGHT_ADD_SET_WHY,
  VOLUME_ADD_SET_WHY,
  type Prescription,
} from "./next-prescription";

/**
 * What the engine's answer means for a workout in progress.
 *
 * Two rules answer a clean session with one more set. The plan's set count is
 * what the logger and the server's start check keep for the whole cycle, so the
 * extra set is only ever enacted by the cycle review (`increase_sets`), never by
 * the next workout. A workout that said "4 sets this time" for a plan of three
 * would promise something it then did not give, and a bodyweight lifter would be
 * sent back to the bottom of the rep range for a set that never arrives.
 *
 * So the workout holds: the same weight, the plan's sets, and for bodyweight
 * work the reps just reached (the engine's own hold at its set ceiling does the
 * same), and says the extra set comes with the cycle review. Everything else is
 * returned untouched. The review and the coach read the engine's answer
 * directly, not this, so what they propose does not change.
 */
export function inCyclePrescription(prescription: Prescription): Prescription {
  const [template, ...args] = prescription.why ?? [];
  const { sets: _sets, ...rest } = prescription;

  if (template === VOLUME_ADD_SET_WHY) {
    return {
      ...rest,
      kind: "hold",
      why: [
        "Every set was clean. Same weight and sets for now; the cycle review offers an extra set.",
      ],
    };
  }

  if (template === BODYWEIGHT_ADD_SET_WHY && typeof args[0] === "number") {
    return {
      ...rest,
      kind: "hold",
      reps: args[0],
      why: [
        "{0} reps in every set. Same target again; the cycle review offers an extra set.",
        args[0],
      ],
    };
  }

  return prescription;
}
