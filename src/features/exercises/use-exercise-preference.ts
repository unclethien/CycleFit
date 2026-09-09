"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  exercisePreferenceResponseSchema,
  type ExercisePreference,
  type ExercisePreferenceUpdate,
} from "@/lib/exercises/preference";
import { fetchJson } from "@/lib/query/fetch-json";
import { preferenceKeys, reviewKeys } from "@/lib/query/keys";

/**
 * The verdict on one exercise, and the one way to change it.
 *
 * Shared by the library's pair of buttons and the review card's single "Not for
 * me", because both send the same partial body to the same route and both have
 * to show what came back rather than what was pressed: setting one flag clears
 * the other, and only the server's answer knows that happened.
 *
 * The stored verdict is seeded from what the caller already has — a server
 * render, or the review's own metrics — so pressing a button is the first
 * request this makes. Every press invalidates the review, because the next
 * review reads both flags as refresh signals and a card explaining a swap by a
 * preference the user just changed is worse than a card that reloads.
 */

export type ExercisePreferenceFlags = { favorite: boolean; disliked: boolean };

export function useExercisePreference(
  exerciseId: string,
  initial: ExercisePreferenceFlags,
) {
  const [flags, setFlags] = useState<ExercisePreferenceFlags>(initial);
  const queryClient = useQueryClient();

  const save = useMutation({
    mutationFn: async (
      patch: ExercisePreferenceUpdate,
    ): Promise<ExercisePreference> => {
      const { preference } = exercisePreferenceResponseSchema.parse(
        await fetchJson<unknown>(`/api/exercises/${exerciseId}/preference`, {
          method: "PUT",
          body: JSON.stringify(patch),
        }),
      );

      return preference;
    },
    onSuccess: (preference) => {
      setFlags({ favorite: preference.favorite, disliked: preference.disliked });
      queryClient.setQueryData(preferenceKeys.detail(exerciseId), preference);
      void queryClient.invalidateQueries({ queryKey: reviewKeys.all });
    },
  });

  return { flags, save };
}
