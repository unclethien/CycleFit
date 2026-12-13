import { beforeEach, describe, expect, it } from "vitest";

import {
  ONBOARDING_DRAFT_KEY,
  clearOnboardingDraft,
  readOnboardingDraft,
  writeOnboardingDraft,
} from "@/lib/onboarding/draft-storage";

function setUserCookie(id: string | null): void {
  document.cookie =
    id === null
      ? "cyclefit_user=; max-age=0; path=/"
      : `cyclefit_user=${encodeURIComponent(id)}; path=/`;
}

describe("onboarding draft storage", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    setUserCookie(null);
  });

  it("stores and restores a draft in sessionStorage tagged with the signed-in account", () => {
    setUserCookie("user-a");

    writeOnboardingDraft({
      step: 2,
      startsOn: "2026-12-14",
      values: { primaryGoal: "Deadlift 200 kg", equipmentSlugs: ["barbell"] },
    });

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeTruthy();

    expect(readOnboardingDraft()).toEqual({
      step: 2,
      startsOn: "2026-12-14",
      values: { primaryGoal: "Deadlift 200 kg", equipmentSlugs: ["barbell"] },
    });
  });

  it("ignores a draft tagged with another account", () => {
    setUserCookie("user-a");
    writeOnboardingDraft({
      step: 1,
      values: { primaryGoal: "Ann's private goal" },
    });

    setUserCookie("user-b");
    expect(readOnboardingDraft()).toBeNull();
  });

  it("does not write or read when no account cookie is present", () => {
    writeOnboardingDraft({ step: 1, values: { primaryGoal: "Untagged" } });
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeNull();
    expect(readOnboardingDraft()).toBeNull();
  });

  it("ignores corrupt or wrong-version entries", () => {
    setUserCookie("user-a");
    window.sessionStorage.setItem(ONBOARDING_DRAFT_KEY, "{not json");
    expect(readOnboardingDraft()).toBeNull();

    window.sessionStorage.setItem(
      ONBOARDING_DRAFT_KEY,
      JSON.stringify({ version: 99, accountId: "user-a", step: 1, values: {} }),
    );
    expect(readOnboardingDraft()).toBeNull();
  });

  it("clears the stored draft", () => {
    setUserCookie("user-a");
    writeOnboardingDraft({ step: 1, values: { primaryGoal: "Keep moving" } });
    clearOnboardingDraft();
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeNull();
    expect(readOnboardingDraft()).toBeNull();
  });
});
