import { describe, expect, it } from "vitest";

import { REST_PREFERENCES } from "@/domain/planning/rest-preference";
import { LEGACY_WHY_TEMPLATES } from "@/domain/progression/legacy-why";
import { MANUAL_SET_SEQUENCE_REASON } from "@/domain/workouts/planned-set-prescription";
import { failureCopy, statusLabel } from "@/features/inspiration/status-copy";
import * as cycleLabels from "@/lib/cycles/labels";
import {
  INSPIRATION_FAILURE_REASONS,
  INSPIRATION_STATUSES,
} from "@/lib/inspiration/contract";
import { SYNC_STATUS_LABELS } from "@/lib/offline/sync-status";
import * as onboardingLabels from "@/lib/onboarding/labels";
import { TRAINING_EXPERIENCES } from "@/lib/onboarding/profile";
import { KIND_CHIP, startingLoadCopy } from "@/lib/progression/why-copy";
import { finishedMessage } from "@/lib/workouts/sync-message";

/*
 * The words the engine uses to store and sync training, which the lifter never
 * reads (DESIGN.md, Vocabulary). Each is matched as a whole word, so "workout",
 * "Saving" and "set by you" stay free; "session" is banned in copy only, never
 * in code, routes or test ids.
 */
const ENGINE_WORDS = [
  /\bsessions?\b/i,
  /\bdeployment\b/i,
  /\bmanual progression\b/i,
  /\bcaptured\b/i,
  /\bdeterministic\b/i,
  /\bprescriptions?\b/i,
  /\bsyncing\b/i,
  /\bqueued\b/i,
  /\b(modality|laterality)\b/i,
];

/** Every string an exported label map, list or sentence holds. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value instanceof Map) return [...value.values()].flatMap(strings);
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(strings);
  }
  return [];
}

const COPY: readonly string[] = [
  ...strings(cycleLabels),
  ...strings(onboardingLabels),
  ...REST_PREFERENCES.flatMap((rest) =>
    TRAINING_EXPERIENCES.flatMap((level) =>
      strings(onboardingLabels.restPreferenceLabel(rest, level)),
    ),
  ),
  ...strings(SYNC_STATUS_LABELS),
  ...strings(KIND_CHIP),
  startingLoadCopy(
    { kind: "any_day", sessions: 3 },
    { dayName: "Pull", exerciseName: "Row" },
  ),
  // The engine's reasons as it words them today.
  ...strings(LEGACY_WHY_TEMPLATES),
  MANUAL_SET_SEQUENCE_REASON,
  ...(["saved", "saving", "pending", "failed"] as const).flatMap((status) =>
    [true, false].map((reachable) => finishedMessage({ status, reachable })),
  ),
  ...INSPIRATION_STATUSES.flatMap((status) =>
    [true, false].map((needsUpload) => statusLabel({ status, needsUpload })),
  ),
  ...INSPIRATION_FAILURE_REASONS.map((reason) => failureCopy(reason)),
];

describe("the words the app speaks in", () => {
  it("reads enough copy to mean something", () => {
    expect(COPY.length).toBeGreaterThan(80);
  });

  it.each(ENGINE_WORDS.map((word) => [String(word), word] as const))(
    "never says %s in a label or a reason",
    (_, word) => {
      expect(COPY.filter((text) => word.test(text))).toEqual([]);
    },
  );
});
