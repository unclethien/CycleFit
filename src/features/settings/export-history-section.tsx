"use client";

import { useRef, useState } from "react";

import { FieldError, Row, Section } from "@/components/nx";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { accountFetch, isStaleAccountError } from "@/lib/query/account-fetch";

/**
 * Settings → "Your data": download the workout history as a CSV file
 * (docs/WORKOUT_EXPORT.md).
 *
 * The file is fetched and handed to the browser as a blob behind a `download`
 * link, rather than opened as a link to the route. In a Home Screen app there
 * is no address bar and no Back button, so a plain link that answered with an
 * error would leave the person on a page of JSON with no way out; fetched, an
 * error is a sentence on this screen and the page never moves. The request is
 * also bound to the signed-in account like every other private call, and a
 * file is only offered once the whole body has arrived.
 *
 * It needs a connection: the history is on the server, and the service worker
 * never caches the API. Offline, the row says so instead of failing on tap.
 */

export const WORKOUT_EXPORT_URL = "/api/settings/export/workouts";

const FALLBACK_FILENAME = "cyclefit-workouts.csv";

const BOM = "﻿";

/** How long the file's blob is kept for the browser to finish saving it. */
const BLOB_LIFETIME_MS = 60_000;

const DESCRIPTION =
  "A CSV file with one row per set of every finished or abandoned workout.";

/** What the file leaves out. Coach conversations exist only where AI is on. */
const LEFT_OUT = {
  withCoach: "Plans, check-ins and coach conversations are not included.",
  withoutCoach: "Plans and check-ins are not included.",
};

const OFFLINE_COPY = "Downloading your history needs a connection.";

const UNREACHABLE_COPY =
  "Could not reach CycleFit. Check your connection and try again.";

const NOT_A_FILE_COPY =
  "CycleFit answered with something that is not your history file. Try again in a moment.";

type ExportState =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "saved"; filename: string }
  | { kind: "failed"; message: string };

/** The server's own sentence for a refusal, or the status when it sent none. */
async function refusalMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body) {
      const { error } = body;
      if (
        typeof error === "object" &&
        error !== null &&
        "message" in error &&
        typeof error.message === "string"
      ) {
        return error.message;
      }
    }
  } catch {
    // A proxy's HTML error page: the status is all there is to say.
  }
  return `Could not download your history (${String(response.status)}). Try again in a moment.`;
}

/** The name the server gave the attachment, or a plain one when it gave none. */
function attachmentName(response: Response): string {
  const header = response.headers.get("content-disposition") ?? "";
  const match = /filename="([^"/\\]+)"/.exec(header);
  return match?.[1] ?? FALLBACK_FILENAME;
}

/**
 * Hands the text to the browser as a file.
 *
 * The byte-order mark the server wrote is dropped by every text decode on the
 * way here, so it is put back: without it Excel reads the file as Latin-1 and
 * garbles accented exercise names. The blob is revoked later rather than at
 * once, because Safari reads it after the click has returned.
 */
function saveFile(text: string, filename: string): void {
  const body = text.startsWith(BOM) ? text : `${BOM}${text}`;
  const url = URL.createObjectURL(new Blob([body], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), BLOB_LIFETIME_MS);
}

export function ExportHistorySection({
  aiEnabled = false,
}: {
  /** `ENABLE_AI`, passed down by the page. */
  aiEnabled?: boolean;
}) {
  const { state: sync } = useSyncEngine();
  const [state, setState] = useState<ExportState>({ kind: "idle" });
  // Set the moment the request leaves: two taps inside one frame would
  // otherwise both find the row enabled.
  const sending = useRef(false);

  const offline = !sync.reachable;
  const preparing = state.kind === "preparing";

  const download = async (): Promise<void> => {
    if (sending.current || offline) return;
    sending.current = true;
    setState({ kind: "preparing" });

    try {
      const response = await accountFetch(WORKOUT_EXPORT_URL);
      if (!response.ok) {
        setState({ kind: "failed", message: await refusalMessage(response) });
        return;
      }
      if (!(response.headers.get("content-type") ?? "").startsWith("text/csv")) {
        setState({ kind: "failed", message: NOT_A_FILE_COPY });
        return;
      }
      const filename = attachmentName(response);
      saveFile(await response.text(), filename);
      setState({ kind: "saved", filename });
    } catch (error) {
      // The account changed while the file was on its way: it is not this
      // screen's to save or to report.
      if (isStaleAccountError(error)) {
        setState({ kind: "idle" });
        return;
      }
      setState({ kind: "failed", message: UNREACHABLE_COPY });
    } finally {
      sending.current = false;
    }
  };

  const footer =
    state.kind === "failed" ? (
      <FieldError message={state.message} testId="export-history-error" />
    ) : state.kind === "saved" ? (
      <span role="status" data-testid="export-history-saved">
        Your history file, {state.filename}, was handed to your browser to save.
      </span>
    ) : (
      `${DESCRIPTION} ${aiEnabled ? LEFT_OUT.withCoach : LEFT_OUT.withoutCoach}`
    );

  return (
    <Section title="Your data" footer={footer}>
      <Row
        icon="download"
        title={preparing ? "Preparing your file…" : "Download workout history"}
        subtitle={offline ? OFFLINE_COPY : "CSV, for a spreadsheet or another app"}
        disabled={offline || preparing}
        onClick={() => void download()}
        testId="export-history"
      />
    </Section>
  );
}
