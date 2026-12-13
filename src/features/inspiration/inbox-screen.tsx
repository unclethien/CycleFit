"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { Icon } from "@/components/icon";
import { Button, FieldError, TextField } from "@/components/nx";
import { RunIcon, runState } from "@/features/inspiration/run-status";
import {
  entryTitle,
  statusLabel,
  statusTone,
} from "@/features/inspiration/status-copy";
import {
  InspirationError,
  listInspirations,
  postDrain,
  postInspirationUpload,
  postInspirationUrl,
} from "@/lib/inspiration/client";
import {
  INSPIRATION_MIME_TYPES,
  MAX_IMAGE_UPLOAD_BYTES,
  MAX_VIDEO_UPLOAD_BYTES,
  type InspirationListItem,
} from "@/lib/inspiration/contract";
import { inspirationKeys } from "@/lib/query/keys";

/**
 * `/inspiration`, the inbox: what you saved, and what became of it, read as a
 * run history. Each saved clip is a run with a status icon and the step it is
 * on, grouped under the day it was saved.
 *
 * Two ways in, one queue out. A link is resolved server-side and may come back
 * asking for the file instead — platform pages cannot be downloaded without a
 * scraper, and this feature refuses to depend on one — so "Needs upload" is a
 * normal state with its own control rather than a failure.
 *
 * Analysis runs in a request, not a daemon: while any entry is claimable this
 * screen posts one drain per set of entries still waiting and re-reads the
 * list. That is the whole worker. It stops as soon as a drain stops making
 * progress, so an entry nothing can claim cannot spin the browser.
 */

/** How often the list re-reads itself while something is still being analysed. */
const POLL_MS = 3_000;

const ACCEPT = Object.keys(INSPIRATION_MIME_TYPES).join(",");

const MEGABYTE = 1024 * 1024;

/**
 * The caps, in the one message that has to name them.
 *
 * The server says "that file is larger than the inbox accepts" and is right to:
 * it does not know which cap applied until it knows the type. The screen does
 * know both, and "too large" without a number is advice nobody can act on.
 */
const TOO_LARGE_COPY = `That file is too large. Videos may be up to ${String(
  MAX_VIDEO_UPLOAD_BYTES / MEGABYTE,
)} MB and photos up to ${String(MAX_IMAGE_UPLOAD_BYTES / MEGABYTE)} MB.`;

/**
 * What to show for a refused request.
 *
 * The inbox's own refusals carry a sentence about the next step, so they are
 * shown as sent. A body cap is the exception — a proxy in front of the app can
 * answer 413 with no reason at all, and either way the caps belong in the copy.
 */
function errorCopy(error: unknown, fallback: string): string {
  if (error instanceof InspirationError) {
    if (error.reason === "too_large" || error.status === 413) return TOO_LARGE_COPY;
    return error.message;
  }
  if (error instanceof Error && error.message !== "") return error.message;
  return fallback;
}

/** An entry the drain route could claim: queued or stuck mid-analysis. */
function isClaimable(entry: InspirationListItem): boolean {
  if (entry.status === "processing") return true;
  return entry.status === "pending" && !entry.needsUpload;
}

/**
 * The inline "upload the file yourself" control on a card the resolvers could
 * not fetch.
 *
 * Its own component so its pending and error state belong to that card: one
 * shared mutation would grey out every prompt in the list and put one card's
 * refusal under all of them.
 */
function NeedsUploadPrompt({ inspirationId }: { inspirationId: string }) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);

  const upload = useMutation({
    mutationFn: (chosen: File) =>
      postInspirationUpload({ file: chosen, inspirationId }),
    onSuccess: () => {
      setFile(null);
      void queryClient.invalidateQueries({ queryKey: inspirationKeys.all });
    },
  });

  return (
    <div className="nx-run-upload" data-testid={`inspiration-upload-${inspirationId}`}>
      <p className="nx-form-note">
        This link could not be downloaded. Save the video or a photo from the app you
        found it in, then attach it here.
      </p>
      <input
        type="file"
        className="nx-file"
        accept={ACCEPT}
        aria-label="Attach the media for this link"
        onChange={(event) => {
          setFile(event.target.files?.[0] ?? null);
        }}
      />
      {upload.isError ? (
        <FieldError
          message={errorCopy(upload.error, "Could not attach that file.")}
          testId={`inspiration-upload-error-${inspirationId}`}
        />
      ) : null}
      <div>
        <Button
          variant="tinted"
          size="sm"
          icon="upload"
          disabled={file === null || upload.isPending}
          onClick={() => {
            if (file === null) return;
            upload.mutate(file);
          }}
        >
          {upload.isPending ? "Attaching…" : "Attach file"}
        </Button>
      </div>
    </div>
  );
}

/** What an entry says about its candidates before you open it. */
function candidateLine(entry: InspirationListItem): string {
  if (entry.candidates.total === 0) return "No exercises found yet";

  const found = `${String(entry.candidates.total)} exercise${
    entry.candidates.total === 1 ? "" : "s"
  } found`;
  return entry.candidates.pendingReview === 0
    ? found
    : `${found}, ${String(entry.candidates.pendingReview)} to review`;
}

/**
 * One saved clip as a ruled row: its status icon, its title and status word,
 * and the step it is on. The row is the way into the review; the upload
 * control a link needs sits under it, outside the link, so choosing a file
 * never opens the entry.
 */
function RunRow({ entry }: { entry: InspirationListItem }) {
  const statusId = useId();
  const stepId = useId();
  const title = entryTitle(entry);

  return (
    <div className="nx-run" data-testid={`inspiration-item-${entry.id}`}>
      <Link
        href={`/inspiration/${entry.id}`}
        className="nx-run-link"
        aria-label={`Open ${title}`}
        aria-describedby={`${statusId} ${stepId}`}
      >
        <RunIcon state={runState(entry)} />
        <span className="nx-run-main">
          <span className="nx-run-title">
            <b>{title}</b>
            <span
              className={
                entry.status === "approved" ? "nx-label nx-run-ok" : "nx-label"
              }
              data-tone={statusTone(entry)}
              id={statusId}
              data-testid={`inspiration-status-${entry.id}`}
            >
              {statusLabel(entry)}
            </span>
          </span>
          <span className="nx-run-step" id={stepId}>
            {candidateLine(entry)}
          </span>
        </span>
        <Icon name="chevronRight" />
      </Link>

      {entry.needsUpload ? <NeedsUploadPrompt inspirationId={entry.id} /> : null}
    </div>
  );
}

/** The day a run was saved, as a heading: Today, Yesterday, or its date. */
function dayHeading(createdAt: string, today: number): string {
  const day = new Date(createdAt);
  const midnight = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const ago = Math.round((today - midnight) / 86_400_000);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(day.getFullYear() === new Date(today).getFullYear() ? {} : { year: "numeric" }),
  });
}

/**
 * The device's local midnight, or null on the server and while hydrating:
 * which day a run falls on depends on the device's clock and zone, and a
 * heading worked out on the server would disagree with the device reading it.
 */
const subscribeToNothing = () => () => {};
function useDeviceToday(): number | null {
  return useSyncExternalStore(
    subscribeToNothing,
    () => {
      const now = new Date();
      return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    },
    () => null,
  );
}

/**
 * Runs in the order they came, split wherever the day changes. Before the
 * device's day is known they share one box with no heading.
 */
function groupByDay(items: readonly InspirationListItem[], today: number | null) {
  const days: { heading: string | null; entries: InspirationListItem[] }[] = [];
  for (const entry of items) {
    const heading = today === null ? null : dayHeading(entry.createdAt, today);
    const last = days.at(-1);
    if (last !== undefined && last.heading === heading) last.entries.push(entry);
    else days.push({ heading, entries: [entry] });
  }
  return days;
}

export function InboxScreen({
  initialItems,
  aiEnabled,
}: {
  initialItems: InspirationListItem[];
  /** Whether a model will analyse the media; a server fact, read at boot. */
  aiEnabled: boolean;
}) {
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const list = useQuery({
    queryKey: inspirationKeys.list(),
    queryFn: ({ signal }) => listInspirations(signal),
    initialData: initialItems,
    // Only while something is moving: a settled inbox is a page, not a feed.
    refetchInterval: (query) =>
      (query.state.data ?? []).some(isClaimable) ? POLL_MS : false,
  });

  const items = list.data;
  /** The exact set still waiting, so a drain that made progress asks again. */
  const claimSignature = items
    .filter(isClaimable)
    .map((entry) => entry.id)
    .join(",");

  const drain = useMutation({
    mutationFn: () => postDrain(),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: inspirationKeys.all });
    },
  });

  /**
   * One drain per set of waiting entries.
   *
   * Keyed on the ids rather than on a boolean: a drain processes at most one
   * entry, so after it lands the remaining set is a different set and gets
   * its own request. When a drain changes nothing the signature is unchanged
   * and nothing is asked again — which is what keeps an entry no worker can
   * claim from being retried forever.
   */
  const drainedFor = useRef<string | null>(null);
  const drainMutate = drain.mutate;
  useEffect(() => {
    if (claimSignature === "") return;
    if (drainedFor.current === claimSignature) return;

    drainedFor.current = claimSignature;
    drainMutate();
  }, [claimSignature, drainMutate]);

  const submit = useMutation({
    mutationFn: async () => {
      const typedTitle = title.trim() === "" ? null : title.trim();
      if (file !== null) {
        await postInspirationUpload({ file, title: typedTitle });
        return;
      }
      await postInspirationUrl(url.trim(), typedTitle);
    },
    onSuccess: () => {
      setUrl("");
      setTitle("");
      setFile(null);
      // The input holds the chosen filename in the DOM, not in React state.
      if (fileInput.current !== null) fileInput.current.value = "";
      void queryClient.invalidateQueries({ queryKey: inspirationKeys.all });
    },
  });

  const canSubmit = (url.trim() !== "" || file !== null) && !submit.isPending;
  const today = useDeviceToday();

  return (
    <main className="nx-page" data-testid="inspiration-screen">
      <header className="nx-pagehdr">
        <Link href="/library" className="nx-iconbtn" aria-label="Back to library">
          <Icon name="chevronLeft" />
        </Link>
        <div>
          <h1>Inspiration</h1>
          <p className="nx-pagehdr-sub">
            Save an exercise from a video, a photo or a link
          </p>
        </div>
      </header>

      <div className="grid gap-4">
        <section className="nx-box">
          <h2 className="nx-box-head">Add something</h2>
          <div className="nx-box-body">
            <div className="nx-field">
              <label className="nx-field-label" htmlFor="inspiration-url">
                Link
              </label>
              <TextField
                id="inspiration-url"
                type="url"
                inputMode="url"
                placeholder="https://…"
                maxLength={2000}
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                }}
                data-testid="inspiration-url"
              />
              <p className="nx-form-note">
                Instagram, TikTok and YouTube links cannot be downloaded, so those ask
                you for the file. A direct link to a video or photo is fetched.
              </p>
            </div>

            <div className="nx-field">
              <label className="nx-field-label" htmlFor="inspiration-file">
                Or a file from this device
              </label>
              <input
                id="inspiration-file"
                ref={fileInput}
                type="file"
                className="nx-file"
                accept={ACCEPT}
                capture="environment"
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                }}
                data-testid="inspiration-file"
              />
            </div>

            <div className="nx-field">
              <label className="nx-field-label" htmlFor="inspiration-title">
                Title (optional)
              </label>
              <TextField
                id="inspiration-title"
                type="text"
                placeholder="e.g. Bulgarian split squat"
                maxLength={120}
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                }}
                data-testid="inspiration-title"
              />
            </div>

            {aiEnabled ? (
              <p className="nx-form-note" data-testid="inspiration-ai-note">
                The clip is analysed and comes back as one or more exercises to review.
                Nothing is added to your library until you say so.
              </p>
            ) : (
              <p className="nx-form-note" data-testid="inspiration-ai-off">
                Analysis is off on this deployment. The media is stored and you name the
                exercise yourself; matching and the four review outcomes work the same
                way.
              </p>
            )}

            {submit.isError ? (
              <FieldError
                message={errorCopy(submit.error, "Could not save that.")}
                testId="inspiration-submit-error"
              />
            ) : null}

            <Button
              variant="primary"
              className="w-full"
              disabled={!canSubmit}
              onClick={() => {
                submit.mutate();
              }}
              data-testid="inspiration-submit"
            >
              {submit.isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </section>

        <h2 className="nx-group-head nx-runs-head">Your inbox</h2>

        {list.isError && items.length === 0 ? (
          <p className="nx-boxnote" data-testid="inspiration-load-error">
            Could not load your inbox. It needs a connection.
          </p>
        ) : null}

        {items.length === 0 ? (
          <p className="nx-boxnote" data-testid="inspiration-empty">
            Nothing saved yet. Paste a link or attach a clip above.
          </p>
        ) : (
          groupByDay(items, today).map((day) => (
            <section className="nx-box" key={day.heading ?? "all"}>
              {day.heading === null ? null : (
                <h3 className="nx-box-head">{day.heading}</h3>
              )}
              {day.entries.map((entry) => (
                <RunRow key={entry.id} entry={entry} />
              ))}
            </section>
          ))
        )}
      </div>
    </main>
  );
}
