"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { checkinDateSchema } from "@/lib/checkins/contract";
import {
  checkinPayloadOf,
  projectCheckin,
  touchedCheckinFields,
  type CheckinField,
  type CheckinProjection,
  type DepartedCheckinOp,
} from "@/lib/checkins/projection";
import { checkinClock, checkinReadQueryOptions } from "@/lib/checkins/read-query";
import type { PendingOp } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { checkinKeys } from "@/lib/query/keys";

/**
 * One day's check-in as this device knows it, for an editor to seed from.
 *
 * The contract a check-in editor relies on:
 *
 * - `projection` is null only while nobody owns the queue. Otherwise it is the
 *   projection for exactly the signed-in owner and `date`, and its fields are
 *   `unknown` until something — the server's read or a queued operation —
 *   actually says.
 * - Merge it into a draft with `mergeCheckinDraft` on every change. The merge
 *   leaves edited fields alone and refuses a projection for another owner or
 *   date, so an answer arriving late cannot overwrite typing or cross a day or
 *   account boundary.
 * - `baseline` says why fields are unknown: `loading`, or `unavailable` when
 *   the read failed or is paused offline. With no baseline an editor offers a
 *   partial edit of the fields the person sets and sends only those.
 *
 * Two reads underneath. The server's answer is keyed on owner and date and
 * kept only while an editor is mounted. The queue is re-read whenever the sync
 * engine speaks, stamped so the hook can tell when a check-in for this date
 * left it. A baseline asked for before that departure cannot say what the
 * operation's fields hold now — it may have been applied or discarded — so
 * those fields go back to `unknown` and the read is asked again; the fresh
 * answer, begun after the departure, settles them.
 */

export type CheckinBaselineState = "loading" | "loaded" | "unavailable";

export type CheckinProjectionResult = {
  projection: CheckinProjection | null;
  baseline: CheckinBaselineState;
};

type QueueRead = { ops: PendingOp[]; readAt: number };

type Tracked = {
  /** The owner, date and queue read this state was derived from. */
  ownerId: string | null;
  date: string;
  from: QueueRead | undefined;
  /** This date's check-ins in `from`, by operation id. */
  present: ReadonlyMap<string, CheckinField[]>;
  departed: DepartedCheckinOp[];
};

/** This date's check-in rows in a queue read, with the fields each touches. */
function checkinsFor(read: QueueRead | undefined, date: string) {
  const present = new Map<string, CheckinField[]>();
  for (const op of read?.ops ?? []) {
    // Rows that do not parse project nothing, so their leaving changes nothing.
    const payload = checkinPayloadOf(op);
    if (payload?.date === date) present.set(op.opId, touchedCheckinFields(payload));
  }
  return present;
}

export function useCheckinProjection(date: string): CheckinProjectionResult {
  const { engine, db, queueOwnerId } = useSyncEngine();
  const queryClient = useQueryClient();
  const validDate = checkinDateSchema.safeParse(date).success;

  useEffect(() => {
    if (engine === null || queueOwnerId === null) return;

    // The engine publishes a count, and the transitions that matter here — a
    // row going `failed`, or leaving — do not always change it, so every
    // notification re-reads the queue rather than keying on the state.
    return engine.subscribe(() => {
      void queryClient.invalidateQueries({ queryKey: checkinKeys.queue(queueOwnerId) });
    });
  }, [engine, queryClient, queueOwnerId]);

  const queue = useQuery({
    queryKey: checkinKeys.queue(queueOwnerId ?? "unavailable"),
    queryFn: async (): Promise<QueueRead> => {
      const ops = db ? await listAllOps(db) : [];
      // Stamped after the read: anything missing from `ops` had left by now.
      return { ops, readAt: checkinClock() };
    },
    enabled: db !== null && queueOwnerId !== null,
    staleTime: 0,
    gcTime: 0,
    // This device's own IndexedDB; connectivity must not pause it.
    networkMode: "always",
  });

  const read = useQuery({
    ...checkinReadQueryOptions(queueOwnerId ?? "unavailable", date),
    enabled: queueOwnerId !== null && validDate,
  });

  const baseline = read.data ?? null;

  /**
   * Departures, derived from consecutive queue reads and adjusted during
   * render — React's prescription for state that follows its inputs, and the
   * pattern `useActiveSession` uses — so no frame shows a stale baseline for a
   * field whose queued answer has just left. A departure is dropped once the
   * baseline in hand was requested after it.
   */
  const [tracked, setTracked] = useState<Tracked>(() => ({
    ownerId: queueOwnerId,
    date,
    from: queue.data,
    present: checkinsFor(queue.data, date),
    departed: [],
  }));

  let current = tracked;
  if (current.ownerId !== queueOwnerId || current.date !== date) {
    current = {
      ownerId: queueOwnerId,
      date,
      from: queue.data,
      present: checkinsFor(queue.data, date),
      departed: [],
    };
  } else if (queue.data !== undefined && current.from !== queue.data) {
    const present = checkinsFor(queue.data, date);
    const departed = [...current.departed];
    for (const [opId, fields] of current.present) {
      if (!present.has(opId))
        departed.push({ opId, fields, goneAt: queue.data.readAt });
    }
    current = { ...current, from: queue.data, present, departed };
  }
  const uncovered = baseline
    ? current.departed.filter((gone) => baseline.requestedAt < gone.goneAt)
    : current.departed;
  if (uncovered.length !== current.departed.length) {
    current = { ...current, departed: uncovered };
  }
  if (current !== tracked) setTracked(current);

  /**
   * Asks again once the answer in hand predates a departure — once per
   * departure. Only while the read is idle: one already in flight was requested
   * before the departure was seen, and when it lands this runs again and asks
   * for one that was not. Once, because a re-ask that fails keeps the old answer
   * and goes idle again; keyed on the answer alone, that would ask again every
   * round trip for as long as the server kept refusing. A later departure is a
   * new reason and asks again; focus and remount heal the rest.
   */
  const newestDeparture =
    baseline === null ? 0 : Math.max(0, ...uncovered.map((gone) => gone.goneAt));
  const askedFor = useRef(0);
  const readIdle = read.fetchStatus === "idle";
  useEffect(() => {
    if (!readIdle || queueOwnerId === null) return;
    if (newestDeparture <= askedFor.current) return;
    askedFor.current = newestDeparture;
    void queryClient.invalidateQueries({
      queryKey: checkinKeys.detail(queueOwnerId, date),
      exact: true,
    });
  }, [newestDeparture, readIdle, queryClient, queueOwnerId, date]);

  if (queueOwnerId === null) return { projection: null, baseline: "unavailable" };

  const projection = projectCheckin({
    ownerId: queueOwnerId,
    date,
    baseline,
    queue: queue.data ? { ownerId: queueOwnerId, ops: queue.data.ops } : null,
    departed: uncovered,
  });

  // From what the projection used, not from what the query holds: an answer it
  // refused — another day, another owner — is no baseline at all.
  const state: CheckinBaselineState =
    projection.baseline === "loaded"
      ? "loaded"
      : read.isError || read.fetchStatus === "paused" || !validDate
        ? "unavailable"
        : "loading";

  return { projection, baseline: state };
}
