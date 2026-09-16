"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { fetchJson } from "@/lib/query/fetch-json";
import { cycleKeys } from "@/lib/query/keys";
import { postAiPlan } from "@/lib/reviews/review-client";

/**
 * Asking the server for a generated cycle.
 *
 * One hook for the four places that ask — the end of onboarding, the empty
 * plan screen, and "Regenerate" on a draft, whether that draft is a first
 * cycle or the one a review proposed — because they are the same request with
 * the same cache consequence, and copies would drift on which keys to
 * invalidate long before they drifted on anything visible.
 *
 * The route differs, though, and the caller cannot be asked to know which:
 * a draft that names the cycle it follows is regenerated from that cycle's
 * review, which is the only request that can see the review's allowed actions.
 * A draft with no predecessor is a first cycle and goes to the generator.
 */

export type GeneratedCycle = {
  cycleId: string;
  /** True when the server handed back a draft that was already waiting. */
  existing?: boolean;
  source?: "deterministic" | "ai";
  summary?: string;
  warnings?: string[];
};

/** What a caller knows about the draft being replaced. */
export type GenerateInput = {
  regenerate?: boolean;
  /**
   * The cycle this draft was planned to follow, when it follows one. Its
   * review is what a replacement is planned from.
   */
  previousCycleId?: string | null;
  /**
   * The day a first cycle opens on, when the caller asked the user for one.
   * Onboarding does; nothing else does, and a draft that follows a cycle takes
   * its dates from that cycle rather than from a request.
   */
  startsOn?: string;
};

export function useGenerateFirstCycle() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      regenerate = false,
      previousCycleId = null,
      startsOn,
    }: GenerateInput = {}): Promise<GeneratedCycle> =>
      previousCycleId === null
        ? fetchJson<GeneratedCycle>("/api/cycles/generate", {
            method: "POST",
            body: JSON.stringify({ regenerate, ...(startsOn ? { startsOn } : {}) }),
          })
        : postAiPlan(previousCycleId, { regenerate }),
    onSuccess: () => {
      // The list changes and, on a regenerate, one detail disappears entirely.
      // The editor itself is server-rendered, so what makes the new plan appear
      // is the caller's `router.refresh()`, not a primed query.
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
    },
  });
}
