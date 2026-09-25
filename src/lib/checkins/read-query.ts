import { queryOptions } from "@tanstack/react-query";
import { ZodError } from "zod";

import { activeAccount, StaleAccountError } from "@/lib/auth/active-account";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";
import { checkinKeys } from "@/lib/query/keys";

import { checkinReadPath, checkinReadSchema } from "./contract";
import type { CheckinBaseline } from "./projection";

/**
 * Reading one day's check-in for the projection (docs/OFFLINE_SYNC.md §2).
 *
 * Browser-only in practice — it reads the bound account — but free of React, so
 * the hook and any imperative caller share one definition of the read.
 */

let stamp = 0;

/**
 * A logical clock for ordering a read against a queue change.
 *
 * Not wall time: two events in the same millisecond are exactly the case that
 * matters (a read started in the same tick a queued check-in was removed), and
 * a counter never ties. Only ever compared with its own stamps.
 */
export function checkinClock(): number {
  stamp += 1;
  return stamp;
}

/**
 * Fetches the day's stored answers for `ownerId`.
 *
 * Refuses to start unless the bound account IS `ownerId`: the key says whose
 * answer this is, and `fetchJson` names the bound account as the expected
 * owner, so the two must be the same person or the answer would be filed under
 * someone it does not describe. After that, `accountFetch` drops an answer that
 * lands once the account has changed.
 *
 * The body is parsed, not cast, and must name the date that was asked for.
 */
export async function fetchCheckinBaseline(
  ownerId: string,
  date: string,
  signal?: AbortSignal,
): Promise<CheckinBaseline> {
  if (activeAccount()?.ownerId !== ownerId) throw new StaleAccountError();

  const requestedAt = checkinClock();
  const body = await fetchJson<unknown>(
    checkinReadPath(date),
    signal ? { signal } : undefined,
  );
  // An answer for another day is a shape this caller cannot use, the same as a
  // malformed one — so it fails as a ZodError too, which is not retried.
  const read = checkinReadSchema
    .refine((answer) => answer.date === date, {
      message: "The server answered for a different day than was asked.",
    })
    .parse(body);

  return { ownerId, date, requestedAt, read };
}

/**
 * The day's read as query options, keyed by owner and date.
 *
 * `staleTime: 0` and `gcTime: 0` because the answer goes stale the moment a
 * queued check-in drains, and a cached copy handed to the next editor that opens
 * would be the pre-drain answer with nothing in the queue left to correct it.
 * Nothing is kept once no editor is looking, so "not loaded" really means not
 * loaded. The default network mode pauses the read offline, which leaves it
 * unloaded rather than failed — the projection's `unknown` either way.
 */
export function checkinReadQueryOptions(ownerId: string, date: string) {
  return queryOptions({
    queryKey: checkinKeys.detail(ownerId, date),
    queryFn: ({ signal }) => fetchCheckinBaseline(ownerId, date, signal),
    staleTime: 0,
    gcTime: 0,
    retry: (failureCount, error) => {
      // None of these improve with another attempt: the account moved, the
      // body is a shape this build cannot read, or the server refused.
      if (isStaleAccountError(error) || error instanceof ZodError) return false;
      if (error instanceof HttpError && error.status < 500) return false;
      return failureCount < 3;
    },
  });
}
