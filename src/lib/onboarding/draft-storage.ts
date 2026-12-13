import { REST_PREFERENCES } from "@/domain/planning/rest-preference";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import {
  EFFORT_SCALES,
  NOVELTY_PREFERENCES,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
  type OnboardingInput,
} from "@/lib/onboarding/profile";

/**
 * In-progress onboarding answers held in `sessionStorage` so a page refresh
 * does not discard what the lifter typed.
 *
 * Tagged with the signed-in account's id from `readUserIdCookie()`. A draft
 * belonging to another account is ignored, and an untagged browser writes
 * nothing — one person's injuries or goals must never appear on another
 * person's form. Never uses `localStorage`.
 *
 * Each draft also carries `basis`, the fingerprint of the saved answers it was
 * started from. Answers saved later, from Settings for instance, change that
 * fingerprint, and the wizard then drops the draft rather than lay it over
 * them: a draft never silently replaces answers saved after it.
 */

export const ONBOARDING_DRAFT_KEY = "cyclefit.onboarding.draft.v2";

const DRAFT_VERSION = 2;
const MAX_STEP_INDEX = 3;

export type OnboardingDraft = {
  step: number;
  startsOn?: string;
  basis: string;
  values: Partial<OnboardingInput>;
};

/**
 * The same answers always give the same text, whatever order their keys were
 * written in, so two sets of answers compare by what they say.
 */
export function answersFingerprint(values: Partial<OnboardingInput>): string {
  return JSON.stringify(values, (_key, value: unknown) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : value,
  );
}

const isString = (value: unknown): boolean => typeof value === "string";
const isNumber = (value: unknown): boolean =>
  typeof value === "number" && Number.isFinite(value);
const isBoolean = (value: unknown): boolean => typeof value === "boolean";
const oneOf =
  (choices: readonly string[]) =>
  (value: unknown): boolean =>
    typeof value === "string" && choices.includes(value);
const listOf =
  (check: (item: unknown) => boolean) =>
  (value: unknown): boolean =>
    Array.isArray(value) && value.every(check);
const isRestriction = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    isString(entry.description) &&
    (entry.movementPatternSlug === undefined || isString(entry.movementPatternSlug))
  );
};

/**
 * What each answer must look like to be laid over the form. A stored answer of
 * the wrong type (from an older shape, or edited by hand) is dropped and the
 * saved answer stands in for it; it is never handed to a field that would
 * throw on it.
 */
const ANSWER_CHECKS: Record<keyof OnboardingInput, (value: unknown) => boolean> = {
  unitSystem: oneOf(UNIT_SYSTEMS),
  effortScale: oneOf(EFFORT_SCALES),
  primaryGoal: isString,
  trainingExperience: oneOf(TRAINING_EXPERIENCES),
  heightCm: isNumber,
  bodyweightKg: isNumber,
  timezone: isString,
  noveltyPreference: oneOf(NOVELTY_PREFERENCES),
  availableDays: listOf(isNumber),
  workoutsPerWeek: (value) => value === null || isNumber(value),
  maxWorkoutMinutes: isNumber,
  includeCardio: isBoolean,
  restPreference: oneOf(REST_PREFERENCES),
  equipmentSlugs: listOf(isString),
  restrictions: listOf(isRestriction),
};

function wellTypedAnswers(values: object): Partial<OnboardingInput> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const check = ANSWER_CHECKS[key as keyof OnboardingInput] as
      ((value: unknown) => boolean) | undefined;
    if (check?.(value) === true) kept[key] = value;
  }
  return kept as Partial<OnboardingInput>;
}

type StoredDraft = OnboardingDraft & {
  version: typeof DRAFT_VERSION;
  accountId: string;
};

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * The stored text exactly as it is, for `useSyncExternalStore`: a string
 * compares equal to itself between reads, where a parsed object never would.
 */
export function readOnboardingDraftText(): string | null {
  const store = storage();
  if (!store) return null;
  try {
    return store.getItem(ONBOARDING_DRAFT_KEY);
  } catch {
    return null;
  }
}

export function readOnboardingDraft(
  accountId: string | null = readUserIdCookie(),
  raw: string | null = readOnboardingDraftText(),
): OnboardingDraft | null {
  if (!accountId) return null;
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const candidate = parsed as Partial<StoredDraft>;
    if (candidate.version !== DRAFT_VERSION) return null;
    if (candidate.accountId !== accountId) return null;
    if (
      typeof candidate.step !== "number" ||
      !Number.isInteger(candidate.step) ||
      candidate.step < 0 ||
      candidate.step > MAX_STEP_INDEX
    ) {
      return null;
    }
    if (typeof candidate.basis !== "string") return null;
    if (
      typeof candidate.values !== "object" ||
      candidate.values === null ||
      Array.isArray(candidate.values)
    ) {
      return null;
    }
    return {
      step: candidate.step,
      ...(typeof candidate.startsOn === "string"
        ? { startsOn: candidate.startsOn }
        : {}),
      basis: candidate.basis,
      values: wellTypedAnswers(candidate.values),
    };
  } catch {
    return null;
  }
}

export function writeOnboardingDraft(
  draft: OnboardingDraft,
  accountId: string | null = readUserIdCookie(),
): void {
  if (!accountId) return;
  const store = storage();
  if (!store) return;

  const payload: StoredDraft = {
    version: DRAFT_VERSION,
    accountId,
    step: draft.step,
    ...(draft.startsOn === undefined ? {} : { startsOn: draft.startsOn }),
    basis: draft.basis,
    values: draft.values,
  };

  try {
    store.setItem(ONBOARDING_DRAFT_KEY, JSON.stringify(payload));
  } catch {
    // Quota or private-mode refusal must never block the form.
  }
}

export function clearOnboardingDraft(): void {
  const store = storage();
  if (!store) return;

  try {
    store.removeItem(ONBOARDING_DRAFT_KEY);
  } catch {
    // Best effort.
  }
}
