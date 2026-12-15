import { describe, expect, it } from "vitest";

import { runState } from "@/features/inspiration/run-status";
import {
  statusLabel,
  statusTone,
  entryTitle,
  failureCopy,
  scoreLabel,
  rungLabel,
} from "@/features/inspiration/status-copy";
import type { InspirationListItem } from "@/lib/inspiration/contract";

/**
 * The run status icon state and the words that go with it.
 *
 * Two functions, one meaning: runState picks the icon, and statusTone/statusLabel
 * pick the words and their tone. Both must agree on which state the entry is in,
 * and the tones must match the meanings.
 */

const entry = (overrides: Partial<InspirationListItem> = {}): InspirationListItem => ({
  id: "test-id",
  status: "pending",
  title: "Test exercise",
  sourceUrl: null,
  resolver: "upload",
  needsUpload: false,
  failureReason: null,
  createdAt: "2026-09-08T12:00:00.000Z",
  media: null,
  candidates: { total: 0, pendingReview: 0 },
  ...overrides,
});

describe("runState() icon state", () => {
  it("maps pending without needsUpload to queued", () => {
    expect(runState(entry({ status: "pending", needsUpload: false }))).toBe("queued");
  });

  it("maps pending with needsUpload to attention", () => {
    expect(runState(entry({ status: "pending", needsUpload: true }))).toBe("attention");
  });

  it("maps processing to working", () => {
    expect(runState(entry({ status: "processing" }))).toBe("working");
  });

  it("maps needs_review to attention", () => {
    expect(runState(entry({ status: "needs_review" }))).toBe("attention");
  });

  it("maps approved to approved", () => {
    expect(runState(entry({ status: "approved" }))).toBe("approved");
  });

  it("maps rejected to rejected", () => {
    expect(runState(entry({ status: "rejected" }))).toBe("rejected");
  });

  it("maps failed to failed", () => {
    expect(runState(entry({ status: "failed" }))).toBe("failed");
  });
});

describe("statusTone() label tone", () => {
  it('returns "failed" for failed entries', () => {
    expect(statusTone(entry({ status: "failed" }))).toBe("failed");
  });

  it('returns "ok" for approved entries', () => {
    expect(statusTone(entry({ status: "approved" }))).toBe("ok");
  });

  it('returns "attn" for needs_review entries', () => {
    expect(statusTone(entry({ status: "needs_review" }))).toBe("attn");
  });

  it('returns "attn" for pending entries that need upload', () => {
    expect(statusTone(entry({ status: "pending", needsUpload: true }))).toBe("attn");
  });

  it('returns "now" for processing entries', () => {
    expect(statusTone(entry({ status: "processing" }))).toBe("now");
  });

  it("returns undefined for queued entries", () => {
    expect(
      statusTone(entry({ status: "pending", needsUpload: false })),
    ).toBeUndefined();
  });

  it("returns undefined for rejected entries", () => {
    expect(statusTone(entry({ status: "rejected" }))).toBeUndefined();
  });
});

describe("statusLabel() label text", () => {
  it('says "Waiting" for pending entries without needsUpload', () => {
    expect(statusLabel(entry({ status: "pending", needsUpload: false }))).toBe(
      "Waiting",
    );
  });

  it('says "Needs upload" for pending entries with needsUpload', () => {
    expect(statusLabel(entry({ status: "pending", needsUpload: true }))).toBe(
      "Needs upload",
    );
  });

  it('says "Analysing" for processing entries', () => {
    expect(statusLabel(entry({ status: "processing" }))).toBe("Analysing");
  });

  it('says "Needs your review" for needs_review entries', () => {
    expect(statusLabel(entry({ status: "needs_review" }))).toBe("Needs your review");
  });

  it('says "Approved" for approved entries', () => {
    expect(statusLabel(entry({ status: "approved" }))).toBe("Approved");
  });

  it('says "Rejected" for rejected entries', () => {
    expect(statusLabel(entry({ status: "rejected" }))).toBe("Rejected");
  });

  it('says "Failed" for failed entries', () => {
    expect(statusLabel(entry({ status: "failed" }))).toBe("Failed");
  });

  it("prioritizes needsUpload over status", () => {
    // needsUpload is true, status is pending — should say "Needs upload", not "Waiting"
    expect(statusLabel(entry({ status: "pending", needsUpload: true }))).toBe(
      "Needs upload",
    );
  });
});

describe("entryTitle()", () => {
  it("returns the title if it is set and non-empty", () => {
    expect(entryTitle(entry({ title: "Bulgarian split squat" }))).toBe(
      "Bulgarian split squat",
    );
  });

  it('returns "Uploaded media" when no title or URL', () => {
    expect(entryTitle(entry({ title: null, sourceUrl: null }))).toBe("Uploaded media");
  });

  it("returns the hostname when no title but a URL is set", () => {
    expect(
      entryTitle(
        entry({
          title: null,
          sourceUrl:
            "https://www.instagram.com/reel/abc123/?utm_source=ig_web_copy_link",
        }),
      ),
    ).toBe("www.instagram.com");
  });

  it("strips empty title and uses hostname fallback", () => {
    expect(
      entryTitle(entry({ title: "   ", sourceUrl: "https://youtube.com/watch?v=abc" })),
    ).toBe("youtube.com");
  });

  it("falls back to the URL string if it does not parse", () => {
    expect(entryTitle(entry({ title: null, sourceUrl: "not a url at all" }))).toBe(
      "not a url at all",
    );
  });
});

describe("failureCopy()", () => {
  it("explains media_unreadable failures", () => {
    expect(failureCopy("media_unreadable")).toContain("file could not be read");
  });

  it("explains ffmpeg_unavailable failures", () => {
    expect(failureCopy("ffmpeg_unavailable")).toContain("cannot read video");
  });

  it("explains analysis_failed failures", () => {
    expect(failureCopy("analysis_failed")).toContain("model could not be reached");
  });

  it("explains analysis_invalid failures", () => {
    expect(failureCopy("analysis_invalid")).toContain("answer was not an analysis");
  });

  it("explains analysis_empty failures", () => {
    expect(failureCopy("analysis_empty")).toContain("found no exercise");
  });
});

describe("scoreLabel()", () => {
  it("formats scores as whole percent with no decimals", () => {
    expect(scoreLabel(0.87)).toBe("87%");
  });

  it("rounds scores to nearest percent", () => {
    expect(scoreLabel(0.875)).toBe("88%");
  });

  it("handles zero and one", () => {
    expect(scoreLabel(0)).toBe("0%");
    expect(scoreLabel(1)).toBe("100%");
  });
});

describe("rungLabel()", () => {
  it("labels exact matches", () => {
    expect(rungLabel("exact")).toBe("Exact name match");
  });

  it("labels alias matches", () => {
    expect(rungLabel("alias")).toBe("Known alias");
  });

  it("labels fuzzy matches", () => {
    expect(rungLabel("fuzzy")).toBe("Similar name");
  });

  it("labels structured matches", () => {
    expect(rungLabel("structured")).toBe("Similar movement");
  });

  it("labels vector matches", () => {
    expect(rungLabel("vector")).toBe("Similar meaning");
  });
});
