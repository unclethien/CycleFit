import { REST_CYCLE_SUMMARY } from "./template-first-cycle";

/**
 * The first-cycle summaries as they were worded before the em dashes came out.
 *
 * A generated draft stores its summary as the finished sentence, so a draft
 * written earlier still carries the old text. It is only read, by
 * `currentDraftSummary`, and never written again.
 */
const LEGACY_SUMMARIES: ReadonlyMap<string, string> = new Map([
  [
    "A cycle of rest — nothing could be scheduled from the answers given.",
    REST_CYCLE_SUMMARY,
  ],
]);

/** The stored summary as the planner words it today; anything else comes back as it is. */
export function currentDraftSummary(summary: string): string {
  return LEGACY_SUMMARIES.get(summary) ?? summary;
}
