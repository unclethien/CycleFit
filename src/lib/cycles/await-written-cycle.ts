import { activeAccount, assertAccountCurrent } from "@/lib/auth/active-account";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";

/**
 * Recovering a plan the connection gave up on.
 *
 * Generating a cycle is one long request, and every hop between the phone and
 * the server has its own patience: Cloudflare's tunnel answers 524 after 100 s,
 * a reverse proxy answers 502 or 504, a dropped radio makes `fetch` itself
 * throw. None of those mean the server stopped. It keeps writing, and a minute
 * later the plan is there — while the screen that asked for it is telling the
 * user to plan by hand. So a failure of that shape is not reported until the
 * cycle list has been read back for a while and stayed empty.
 *
 * Browser-safe — no server imports.
 */

/**
 * Whether a failed generate call may still be writing its cycle.
 *
 * True for the failures that come from between the phone and the server rather
 * than from the server: the gateway-class statuses a proxy answers when the
 * origin is still working, and the `TypeError` `fetch` throws when the
 * connection itself is lost. Anything the server said itself — a refused date,
 * a rate limit, an internal error — is final, and nothing was written.
 */
export function mayHaveLandedAnyway(error: unknown): boolean {
  if (error instanceof HttpError) {
    return error.status === 502 || error.status === 504 || error.status === 524;
  }
  return error instanceof TypeError;
}

export type PollPace = {
  /** Reads of the cycle list before giving up, the first one immediate. */
  attempts: number;
  /** Pause between two reads. */
  intervalMs: number;
};

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Reads the cycle list until a cycle appears or the attempts run out.
 *
 * The caller only gets here when the list was empty a moment ago, so the first
 * cycle listed is the one being waited for. A read that fails — the same
 * connection that just dropped the generate call — counts as an attempt and
 * is tried again after the interval rather than ending the wait.
 *
 * An aborted `signal` ends the wait with null: the screen that asked has gone,
 * and nothing should be read or routed on its behalf.
 *
 * The wait belongs to the account that was signed in when it began. If another
 * account takes over during it, the wait ends with `StaleAccountError` before
 * the next read: that account's list would name that account's cycle, and the
 * screen would route there.
 */
export async function awaitWrittenCycle(
  pace: PollPace,
  signal?: AbortSignal,
): Promise<string | null> {
  const account = activeAccount();

  for (let attempt = 0; attempt < pace.attempts; attempt += 1) {
    if (attempt > 0) await sleep(pace.intervalMs, signal);
    if (signal?.aborted) return null;
    assertAccountCurrent(account);

    try {
      const { cycles } = await fetchJson<{ cycles: { id: string }[] }>("/api/cycles");
      const written = cycles[0];
      if (written !== undefined) return written.id;
    } catch (error) {
      // Not a failed read to try again: the account it was for has gone.
      if (isStaleAccountError(error)) throw error;
      // The list could not be read this time; the next attempt may do better.
    }
  }

  return null;
}

/**
 * How long a screen keeps asking for a draft whose request the connection gave
 * up on while the planner is still at it: three minutes of reads, five seconds
 * apart. That covers a normal run, a minute or two; the planner's own worst
 * case is longer, and a screen that gives up first leaves the draft waiting for
 * the next visit rather than losing it.
 */
export const DRAFT_POLL_PACE: PollPace = { attempts: 36, intervalMs: 5_000 };

/**
 * Reads that find the planner idle and no new draft before the wait is given up
 * on. One more than the first, because a run that has just finished may not have
 * written its draft yet.
 */
const IDLE_READS_BEFORE_GIVING_UP = 2;

/** What the server says about planning: still at it, and which draft waits. */
export type PlannerStatus = { planning: boolean; cycleId: string | null };

/**
 * Sends a planning request and, when the connection gives up on it, waits for
 * the draft the server is still writing instead of asking again.
 *
 * Planning with the model is one long request, and a tunnel answers 524 before
 * the server has finished. The server keeps going, so a failure of that shape is
 * read back until the planner is idle and a draft other than `replacing` is
 * waiting. The wait lasts while the planner is busy; once it reads idle with no
 * new draft, one more read is allowed for a draft still being written and then
 * the original failure is reported, instead of polling out the whole budget for
 * a run that ended without writing anything. A request refused with a conflict
 * gets the same reading: when the planner is busy, that is another request of
 * the user's still writing the draft this one would have, and it is waited for;
 * when it has just finished, its draft is taken; when neither, the conflict was
 * about something else and stands.
 *
 * `replacing` is the draft on screen, which a regenerate leaves in place until
 * the new one lands and which would otherwise be read back as the answer.
 */
export async function planOrAwaitDraft<T extends { cycleId: string }>(
  send: () => Promise<T>,
  read: (signal?: AbortSignal) => Promise<PlannerStatus>,
  replacing: string | null,
  pace: PollPace,
  signal?: AbortSignal,
): Promise<T | { cycleId: string; existing: false }> {
  try {
    return await send();
  } catch (error) {
    const dropped = mayHaveLandedAnyway(error);
    const conflict = error instanceof HttpError && error.status === 409;
    if (!dropped && !conflict) throw error;

    const account = activeAccount();
    let idleReads = 0;
    for (let attempt = 0; attempt < pace.attempts; attempt += 1) {
      if (attempt > 0) await sleep(pace.intervalMs, signal);
      if (signal?.aborted) throw error;
      assertAccountCurrent(account);

      let status: PlannerStatus;
      try {
        status = await read(signal);
      } catch (readError) {
        if (isStaleAccountError(readError)) throw readError;
        // The read can fail the way the request did; the next one may not.
        if (conflict) throw error;
        continue;
      }
      if (status.planning) {
        idleReads = 0;
        continue;
      }
      if (status.cycleId !== null && status.cycleId !== replacing)
        return { cycleId: status.cycleId, existing: false };
      // Idle, and nothing new waits. A conflict that finds this on its first
      // read was about something else; a dropped request gets one more read.
      idleReads += 1;
      if ((conflict && attempt === 0) || idleReads >= IDLE_READS_BEFORE_GIVING_UP)
        throw error;
    }
    throw error;
  }
}
