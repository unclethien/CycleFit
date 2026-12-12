import { queryOptions } from "@tanstack/react-query";

import type { RecordEntry } from "@/domain/stats/records";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";

/** The window the Overview reads, in weeks: half a year of squares. */
export const OVERVIEW_WEEKS = 26;

/**
 * How many records the timeline lists: a standing best per category per lift,
 * newest first. Only the timeline reads this capped list; the Records figure
 * and each lift's Best come off fields counted over every record.
 */
const RECORD_LIMIT = 50;

export type RecordsResponse = {
  limit: number;
  weeks: number;
  /** The first day of the window `inWindow` counts, as the activity grid opens. */
  since: string;
  /** Records set on or after `since`, counted over every record held. */
  inWindow: number;
  /** One standing best per lift, in the preferred category order. */
  bests: RecordEntry[];
  /** The newest `limit` records, for the timeline. */
  records: RecordEntry[];
};

/**
 * The records read, as the Overview and the Exercises tab both make it.
 *
 * One definition so the two tabs ask the identical question under the
 * identical key, and one request serves both. The window rides in the key as
 * well as the address, because a count over twelve weeks and one over
 * twenty-six are different answers.
 */
export function recordsQueryOptions(weeks: number) {
  return queryOptions({
    queryKey: [...statsKeys.records(RECORD_LIMIT), weeks] as const,
    queryFn: () =>
      fetchJson<RecordsResponse>(
        `/api/stats/records?limit=${String(RECORD_LIMIT)}&weeks=${String(weeks)}`,
      ),
    retry: false,
  });
}
