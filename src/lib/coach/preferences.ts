import { z } from "zod";

export const COACH_PERSONALITIES = [
  "supportive",
  "calm",
  "energetic",
  "direct",
] as const;
export const COACH_RESPONSE_LENGTHS = ["concise", "detailed"] as const;

export const DEFAULT_COACH_PREFERENCES = {
  coachName: "Kai",
  coachPersonality: "supportive",
  coachResponseLength: "concise",
} as const;

// Check before trimming so tabs/newlines cannot disappear into an accepted name.
// Names remain untrusted display data, never model instructions or HTML.
export const coachNameSchema = z
  .string()
  .refine(
    (value) => !/\p{Cc}/u.test(value),
    "Coach name cannot contain control characters.",
  )
  .transform((value) => value.trim())
  .pipe(z.string().min(1, "Enter a coach name.").max(40, "Use at most 40 characters."));

export const coachPreferencesSchema = z.object({
  coachName: coachNameSchema.default(DEFAULT_COACH_PREFERENCES.coachName),
  coachPersonality: z
    .enum(COACH_PERSONALITIES)
    .default(DEFAULT_COACH_PREFERENCES.coachPersonality),
  coachResponseLength: z
    .enum(COACH_RESPONSE_LENGTHS)
    .default(DEFAULT_COACH_PREFERENCES.coachResponseLength),
});

export type CoachPreferences = z.infer<typeof coachPreferencesSchema>;

/** Defaults only at read/merge boundaries; omitted writes must preserve stored values. */
export function withCoachDefaults(value: {
  coachName?: string | null | undefined;
  coachPersonality?: CoachPreferences["coachPersonality"] | null | undefined;
  coachResponseLength?: CoachPreferences["coachResponseLength"] | null | undefined;
}): CoachPreferences {
  return {
    coachName: value.coachName ?? DEFAULT_COACH_PREFERENCES.coachName,
    coachPersonality:
      value.coachPersonality ?? DEFAULT_COACH_PREFERENCES.coachPersonality,
    coachResponseLength:
      value.coachResponseLength ?? DEFAULT_COACH_PREFERENCES.coachResponseLength,
  };
}
