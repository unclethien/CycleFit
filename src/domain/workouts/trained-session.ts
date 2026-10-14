/**
 * Whether a session makes its day one the user has trained.
 *
 * A workout started by mistake and abandoned with nothing logged is not
 * training: its day stays open to swap, rotate, reset or delete, and it drops
 * out of review adherence. A session still open counts (the user discards it
 * first), and so does one that was finished, even with no sets. The session row
 * is never deleted either way.
 *
 * Browser-safe: the swap picker, the workout header and the review all read it.
 */
export function countsAsTrained(session: {
  status: string;
  completedSets: number;
}): boolean {
  return session.status !== "abandoned" || session.completedSets > 0;
}
