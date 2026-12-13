/**
 * A distinct client address per spec file, for the auth rate limiter's sake.
 *
 * The limiter (`src/server/http/rate-limit.ts`) allows 20 passkey ceremonies a
 * minute per client address, and `TRUSTED_PROXY_HOPS` defaults to 1, so the
 * bucket key is the last `X-Forwarded-For` hop — the address an appending
 * proxy would have written. A browser talking straight to localhost sends no
 * such header, so every journey in the suite falls into the single "unknown"
 * bucket and they consume one shared allowance between them. With enough
 * journeys registering in quick succession, a later one meets "Too many
 * requests" on a screen that has nothing to do with rate limiting.
 *
 * Giving each spec file its own address restores the production shape, where
 * two people registering from two networks do not spend each other's budget.
 * It costs no coverage: the limiter's own behaviour is a unit-tested contract,
 * and no journey asserts on it.
 *
 * Addresses come from the RFC 5737 documentation range, which is never
 * routable. Keep them distinct — a duplicate silently re-shares a bucket.
 */
export const CLIENT_ADDRESS = {
  accountSwitch: "192.0.2.18",
  aiNextCycle: "192.0.2.11",
  auth: "192.0.2.1",
  catchUp: "192.0.2.41",
  checkinEditor: "192.0.2.23",
  coachConversation: "192.0.2.8",
  coachPreferences: "192.0.2.2",
  cycleReview: "192.0.2.10",
  designCapture: "192.0.2.24",
  firstCycleLength: "192.0.2.25",
  freestyleWorkout: "192.0.2.44",
  inspiration: "192.0.2.12",
  inspirationAi: "192.0.2.13",
  library: "192.0.2.3",
  offlineWorkout: "192.0.2.4",
  planControls: "192.0.2.5",
  planning: "192.0.2.6",
  previousPerformance: "192.0.2.9",
  privateMedia: "192.0.2.22",
  push: "192.0.2.15",
  restPreference: "192.0.2.45",
  safeArea: "192.0.2.17",
  securityHeaders: "192.0.2.43",
  setRecording: "192.0.2.61",
  settingsSaveBar: "192.0.2.52",
  stats: "192.0.2.14",
  swPrivateCache: "192.0.2.19",
  swUpdate: "192.0.2.42",
  timeBudget: "192.0.2.16",
  todayNarrow: "192.0.2.73",
  workoutRecovery: "192.0.2.7",
  loggerLayout: "192.0.2.46",
  workoutWeightCarry: "192.0.2.40",
} as const;

/** Headers presenting `address` as the client a trusted proxy forwarded. */
export function forwardedFor(address: string): Record<string, string> {
  return { "x-forwarded-for": address };
}
