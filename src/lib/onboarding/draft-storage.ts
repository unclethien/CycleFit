import { readUserIdCookie } from "@/lib/auth/user-cookie";
import type { OnboardingInput } from "@/lib/onboarding/profile";

/**
 * In-progress onboarding answers held in `sessionStorage` so a page refresh
 * does not discard what the lifter typed.
 *
 * Tagged with the signed-in account's id from `readUserIdCookie()`. A draft
 * belonging to another account is ignored, and an untagged browser writes
 * nothing — one person's injuries or goals must never appear on another
 * person's form. Never uses `localStorage`.
 */

export const ONBOARDING_DRAFT_KEY = "cyclefit.onboarding.draft.v1";

const DRAFT_VERSION = 1;
const MAX_STEP_INDEX = 3;

export type OnboardingDraft = {
  step: number;
  startsOn?: string;
  values: Partial<OnboardingInput>;
};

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
      values: candidate.values,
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
