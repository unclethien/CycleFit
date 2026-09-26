import type {
  InspirationFailureReason,
  InspirationListItem,
  InspirationStatus,
  MatchRung,
} from "@/lib/inspiration/contract";

/**
 * The words the inbox and the review screen put on a stored enum.
 *
 * One module for both, because they say the same things about the same entry
 * from two distances: the list card names a status, the review screen names it
 * again beside the reason it stopped there. Two copies would drift, and a
 * status chip that disagreed with the sentence under it is worse than either.
 */

const STATUS_LABELS: Record<InspirationStatus, string> = {
  pending: "Queued",
  processing: "Analysing",
  needs_review: "Needs your review",
  approved: "Approved",
  rejected: "Rejected",
  failed: "Failed",
};

/**
 * What an entry's chip says.
 *
 * `needsUpload` wins over the status because it is the one state that asks the
 * reader for something: a link the resolvers could not fetch sits at `pending`
 * forever otherwise, and "Queued" would be a lie about a queue nothing will
 * ever claim it from.
 */
export function statusLabel(
  entry: Pick<InspirationListItem, "status" | "needsUpload">,
) {
  return entry.needsUpload && entry.status === "pending"
    ? "Needs upload"
    : STATUS_LABELS[entry.status];
}

/**
 * The status label's tone: approved is work done, failed is the one red, the
 * two states that wait on the reader are amber, and analysing is "now".
 * Queued and rejected stay neutral.
 */
export function statusTone(
  entry: Pick<InspirationListItem, "status" | "needsUpload">,
): "ok" | "failed" | "attn" | "now" | undefined {
  if (entry.status === "failed") return "failed";
  if (entry.status === "approved") return "ok";
  if (entry.status === "needs_review") return "attn";
  if (entry.needsUpload && entry.status === "pending") return "attn";
  if (entry.status === "processing") return "now";
  return undefined;
}

/**
 * Why processing stopped, and what to do about it.
 *
 * Every `analysis_*` reason ends by pointing at the name form, because that is
 * literally what is on the screen under it: an entry the model could not read
 * is still an exercise the person filming it can name.
 */
const FAILURE_COPY: Record<InspirationFailureReason, string> = {
  media_unreadable:
    "This file could not be read. Upload it again, or try a different clip.",
  ffmpeg_unavailable:
    "This deployment cannot read video. A photo of the exercise works instead.",
  analysis_failed: "The model could not be reached. Name the exercise yourself below.",
  analysis_invalid:
    "The model's answer was not an analysis. Name the exercise yourself below.",
  analysis_empty:
    "The model found no exercise in this. Name it yourself below if you know it.",
};

export function failureCopy(reason: InspirationFailureReason): string {
  return FAILURE_COPY[reason];
}

/** How a match was found, so a score has a meaning beside it. */
const RUNG_LABELS: Record<MatchRung, string> = {
  exact: "Exact name match",
  alias: "Known alias",
  fuzzy: "Similar name",
  structured: "Similar movement",
  vector: "Similar meaning",
};

export function rungLabel(rung: MatchRung): string {
  return RUNG_LABELS[rung];
}

/** A 0..1 score as whole percent — two decimals of a guess is false precision. */
export function scoreLabel(score: number): string {
  return `${String(Math.round(score * 100))}%`;
}

/**
 * What to call an entry that has no title.
 *
 * The host, not the whole URL: a share link is 120 characters of tracking
 * parameters, and "instagram.com" is the part that tells the reader which of
 * their saved clips this is.
 */
export function entryTitle(entry: Pick<InspirationListItem, "title" | "sourceUrl">) {
  if (entry.title !== null && entry.title.trim() !== "") return entry.title;
  if (entry.sourceUrl === null) return "Uploaded media";

  try {
    return new URL(entry.sourceUrl).host;
  } catch {
    // A stored URL that no longer parses is still an entry worth listing.
    return entry.sourceUrl;
  }
}
