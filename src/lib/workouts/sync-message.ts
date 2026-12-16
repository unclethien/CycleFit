import { SYNC_STATUS_LABELS, type SyncStatus } from "@/lib/offline/sync-status";

export type SyncMessageTone = "now" | "warn" | "failed";

/**
 * The one line the logger header says about sync, or null when there is nothing
 * to say.
 *
 * Said only when it is news: a change that could not be saved, being offline
 * (which is when someone wonders whether a set counted), or changes still on
 * their way. A settled queue on a connected phone has nothing to report. The
 * words are the five the sync status defines; the counts are in changes, the
 * word DESIGN.md gives to one recorded thing that has not reached the server.
 *
 * A failure and being offline are both worth knowing and are not exclusive, so
 * a failure is said first and, when the phone is also offline, the offline
 * state and what waits on the phone follow it on the same line.
 */
export function workoutSyncMessage({
  reachable,
  status,
  queued,
  failed,
}: {
  reachable: boolean;
  status: SyncStatus;
  /** Changes waiting to be sent, not counting any that failed. */
  queued: number;
  /** Changes the server refused. */
  failed: number;
}): { message: string; tone: SyncMessageTone } | null {
  const changes = (count: number): string =>
    count === 1 ? "1 change" : `${String(count)} changes`;

  const offline =
    queued === 0
      ? SYNC_STATUS_LABELS.offline
      : `${SYNC_STATUS_LABELS.offline} · ${changes(queued)} on this phone`;

  if (failed > 0) {
    const refused = `${SYNC_STATUS_LABELS.failed} · ${changes(failed)}`;
    return {
      message: reachable ? refused : `${refused} · ${offline}`,
      tone: "failed",
    };
  }
  if (!reachable) return { message: offline, tone: "warn" };
  if (queued === 0) return null;

  return status === "saving"
    ? { message: `${SYNC_STATUS_LABELS.saving} · ${changes(queued)}`, tone: "now" }
    : { message: `${SYNC_STATUS_LABELS.pending} · ${changes(queued)}`, tone: "warn" };
}

/**
 * What finishing a workout says in the toast, in the queue's own words.
 *
 * The finish is written to this phone before anything else happens, so the line
 * is always true of the phone; what varies is whether the server has it. It
 * never claims "Saved" for a finish still on its way (PRODUCT_SPEC §14): on a
 * connected phone the drain is already running and the line says so, and with
 * no connection it says plainly that the workout is on this phone and will go
 * when the phone is back online.
 */
export function finishedMessage(
  state: { status: SyncStatus; reachable: boolean } | null | undefined,
): string {
  if (!state || state.status === "saved") return "Workout finished";
  if (state.status === "failed") {
    return "Workout finished · saved on this phone, sync needs a look";
  }
  if (!state.reachable) {
    return "Workout finished · saved on this phone, will sync when online";
  }
  return `Workout finished · ${SYNC_STATUS_LABELS.saving}`;
}
