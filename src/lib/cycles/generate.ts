"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { fetchJson } from "@/lib/query/fetch-json";
import { cycleKeys } from "@/lib/query/keys";

/**
 * Asking the server for a first cycle.
 *
 * One hook for the three places that ask — the end of onboarding, the empty
 * plan screen, and "Regenerate" on a draft — because they are the same request
 * with the same cache consequence, and three copies would drift on which keys
 * to invalidate long before they drifted on anything visible.
 */

export type GeneratedCycle = {
  cycleId: string;
  /** True when the server handed back a draft that was already waiting. */
  existing?: boolean;
  source?: "deterministic" | "ai";
  summary?: string;
  warnings?: string[];
};

export function useGenerateFirstCycle() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ regenerate = false }: { regenerate?: boolean } = {}) =>
      fetchJson<GeneratedCycle>("/api/cycles/generate", {
        method: "POST",
        body: JSON.stringify({ regenerate }),
      }),
    onSuccess: () => {
      // The list changes and, on a regenerate, one detail disappears entirely.
      // The editor itself is server-rendered, so what makes the new plan appear
      // is the caller's `router.refresh()`, not a primed query.
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
    },
  });
}
