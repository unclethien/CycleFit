"use client";

import type { UseFormRegisterReturn } from "react-hook-form";

/**
 * A 1-5 self-report question, with "unanswered" as a real answer.
 *
 * Three operations carry these scales — `checkin` carries energy, soreness and
 * sleep quality, and `start_session` and `finish_session` both carry energy and
 * soreness — and all three read them off the same kind of question, so they get
 * the same control rather than one each. Before this existed the check-in owned
 * the only copy, and the finish panel would have been the second.
 *
 * The blank option is load-bearing rather than cosmetic. Every one of these
 * fields is optional in its payload, and an unanswered question has to arrive
 * absent: the check-in applier replaces the whole row, and `finishSession`
 * strips undefined so an absent value leaves the column alone — which is what
 * keeps a skipped question at the end of a workout from erasing the answer given
 * at the start of it. Zero would mean "not sore at all" in both places.
 *
 * Presentation only, apart from taking RHF's own registration object: the
 * caller decides the field name and the parse (`setValueAs: nullableNumber`),
 * because the caller is the one that owns the schema.
 */

const SELECT_CLASS =
  "rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2";

export const FIVE_POINT_SCORES = [1, 2, 3, 4, 5] as const;

export function FivePointScaleField({
  label,
  testId,
  registration,
}: {
  label: string;
  testId: string;
  registration: UseFormRegisterReturn;
}) {
  return (
    <label className="flex flex-col gap-2">
      <span className="text-sm">{label}</span>
      <select data-testid={testId} className={SELECT_CLASS} {...registration}>
        <option value="">—</option>
        {FIVE_POINT_SCORES.map((score) => (
          <option key={score} value={score}>
            {score}
          </option>
        ))}
      </select>
    </label>
  );
}
