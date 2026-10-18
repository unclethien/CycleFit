"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { z } from "zod";

import {
  DRAFT_POLL_PACE,
  planOrAwaitDraft,
  type PlannerStatus,
  type PollPace,
} from "@/lib/cycles/await-written-cycle";
import { newOperationId } from "@/lib/offline/uuid";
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
  /**
   * The draft being regenerated. A request the connection cuts is read back
   * until a different draft is waiting, and this is what tells the old one from
   * the new.
   */
  replacing?: string;
  /**
   * Whether a request the connection cut is read back here. The caller that
   * keeps its own wait (onboarding's recovery screen) turns it off.
   */
  readBack?: boolean;
};

const plannerStatusSchema = z.strictObject({
  planning: z.boolean(),
  cycleId: z.uuid().nullable(),
});

/** Whether a plan is still being drafted, and the generated draft waiting. */
async function readFirstCycleStatus(signal?: AbortSignal): Promise<PlannerStatus> {
  return plannerStatusSchema.parse(
    await fetchJson<unknown>("/api/cycles/generate", { ...(signal ? { signal } : {}) }),
  );
}

export function useGenerateFirstCycle(pace: PollPace = DRAFT_POLL_PACE) {
  const queryClient = useQueryClient();

  /**
   * Aborted when the screen that asked goes away. The request is a mutation,
   * and a mutation runs on after its component has gone; the read-back would
   * otherwise keep polling and hand its caller a draft to navigate to from
   * wherever the user went next.
   */
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => {
      controller.abort();
    };
  }, []);

  return useMutation({
    mutationFn: ({
      regenerate = false,
      previousCycleId = null,
      startsOn,
      replacing,
      readBack = true,
    }: GenerateInput = {}): Promise<GeneratedCycle> => {
      const signal = leaving.current?.signal;
      if (previousCycleId !== null) {
        return postAiPlan(
          previousCycleId,
          { regenerate, replacing: replacing ?? null },
          signal,
          pace,
        );
      }
      const requestId = newOperationId();
      const send = () =>
        fetchJson<GeneratedCycle>("/api/cycles/generate", {
          method: "POST",
          body: JSON.stringify({
            regenerate,
            requestId,
            ...(startsOn ? { startsOn } : {}),
          }),
        });
      return readBack
        ? planOrAwaitDraft(send, readFirstCycleStatus, replacing ?? null, pace, signal)
        : send();
    },
    onSuccess: () => {
      // The list changes and, on a regenerate, one detail disappears entirely.
      // The editor itself is server-rendered, so what makes the new plan appear
      // is the caller's `router.refresh()`, not a primed query.
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
    },
  });
}
