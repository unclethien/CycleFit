"use client";

/**
 * A 1-5 self-report question, with "unanswered" as a real answer.
 *
 * Three operations carry these scales — `checkin` carries energy, soreness and
 * sleep quality, and `start_session` and `finish_session` both carry energy and
 * soreness — and all three read them off the same kind of question, so they get
 * the same control rather than one each.
 *
 * Five buttons, no default. Nothing is selected until the user taps, and tapping
 * the selected button again clears it, so `null` stays reachable after an
 * answer. That matters because every one of these fields is optional in its
 * payload and an unanswered question has to arrive absent: the check-in applier
 * replaces the whole row, and `finishSession` strips undefined so an absent
 * value leaves the column alone — which is what keeps a skipped question at the
 * end of a workout from erasing the answer given at the start of it. Zero would
 * mean "not sore at all" in both places.
 *
 * Each cell carries its step along the scale's own polarity — a high soreness
 * is bad where a high energy is good — as a data attribute the stylesheet reads
 * (`.nx-scale button[data-scale-step]`): a tick under each number runs the
 * ramp from its faintest level at the bad end to its fullest at the good end,
 * the contribution graph's own "less … more" legend. The end labels carry the
 * meaning without it.
 *
 * The buttons are toggles (`aria-pressed`), not radios. A radio group promises
 * arrow-key movement and a checked option that stays checked when activated
 * again; this control does neither, and a screen reader told "radio" would
 * clear an answer by re-confirming it. Pressed buttons describe what actually
 * happens, and match the day and equipment pickers.
 *
 * Presentation only: a value and a callback, so the caller owns the schema and
 * the field binding.
 */

export type ScalePolarity = "higher-is-better" | "higher-is-worse";

export const FIVE_POINT_SCORES = [1, 2, 3, 4, 5] as const;
export type FivePointScore = (typeof FIVE_POINT_SCORES)[number];

/** Which colour step a score takes: step 1 is always the "bad" end. */
export function scaleStep(
  score: FivePointScore,
  polarity: ScalePolarity,
): FivePointScore {
  return polarity === "higher-is-better" ? score : ((6 - score) as FivePointScore);
}

/**
 * The words and polarity for each self-report scale, shared by every form that
 * asks it so "Soreness" cannot drift between the check-in and the finish panel.
 */
export const SCALE_COPY = {
  energy: {
    label: "Energy",
    polarity: "higher-is-better",
    lowLabel: "Drained",
    highLabel: "Fresh",
  },
  soreness: {
    label: "Soreness",
    polarity: "higher-is-worse",
    lowLabel: "None",
    highLabel: "Very sore",
  },
  sleepQuality: {
    label: "Sleep",
    polarity: "higher-is-better",
    lowLabel: "Poor",
    highLabel: "Great",
  },
} as const satisfies Record<
  string,
  { label: string; polarity: ScalePolarity; lowLabel: string; highLabel: string }
>;

export function FivePointScaleField({
  label,
  testId,
  value,
  onChange,
  lowLabel,
  highLabel,
  polarity,
  describedBy,
}: {
  label: string;
  testId: string;
  value: number | null;
  onChange: (next: FivePointScore | null) => void;
  lowLabel: string;
  highLabel: string;
  polarity: ScalePolarity;
  /** Ids of lines outside the control that describe the answer, if any. */
  describedBy?: string | undefined;
}) {
  return (
    <fieldset
      role="group"
      aria-label={label}
      aria-describedby={describedBy}
      data-testid={testId}
      className="nx-scale"
    >
      <legend className="nx-stepper-label">{label}</legend>
      <div className="nx-scale-cells">
        {FIVE_POINT_SCORES.map((score) => {
          const selected = value === score;

          return (
            <button
              key={score}
              type="button"
              aria-pressed={selected}
              data-testid={`${testId}-${score}`}
              data-scale-step={scaleStep(score, polarity)}
              className="tabular-nums"
              onClick={() => onChange(selected ? null : score)}
            >
              {score}
            </button>
          );
        })}
      </div>
      <div className="nx-scale-ends">
        <span>{lowLabel}</span>
        <span>{highLabel}</span>
      </div>
    </fieldset>
  );
}
