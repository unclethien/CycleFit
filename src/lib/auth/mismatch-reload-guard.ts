/**
 * Stops a tab from replacing its document over and over for the same reason.
 *
 * A document opened with a companion cookie naming A may hold server-rendered
 * props for A. When its first answer from the server names someone else, the
 * account changed after the page was requested, so the document is replaced
 * and the fresh one is rendered for the session as it is now.
 *
 * A browser that refuses to write the companion cookie keeps it naming A while
 * the session is B, and so every fresh document would see the same pair and
 * reload again. The pair is therefore remembered for this tab, briefly: the
 * second time it comes up, the document was requested after the server had
 * already answered B, so its render is B's and only the cookie is stale — and
 * the cookie authorizes nothing (src/lib/auth/user-cookie.ts).
 *
 * The memory is short so that a later, genuine account change with the same
 * pair still gets its reload; each repeat renews it, so a tab whose cookie
 * stays stuck keeps not reloading.
 */

export const MISMATCH_RELOAD_KEY = "cyclefit.account-mismatch-reload";

/** Long enough for one reload's round trip; short enough that it is not a standing exemption. */
export const MISMATCH_RELOAD_TTL_MS = 60_000;

type Marker = { hint: string; answered: string | null; at: number };

function readMarker(raw: string | null): Marker | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "hint" in parsed &&
      "answered" in parsed &&
      "at" in parsed &&
      typeof parsed.hint === "string" &&
      (typeof parsed.answered === "string" || parsed.answered === null) &&
      typeof parsed.at === "number"
    ) {
      return { hint: parsed.hint, answered: parsed.answered, at: parsed.at };
    }
  } catch {
    // A value this module did not write is no marker.
  }
  return null;
}

/**
 * Returns the check the coordinator makes before replacing a document whose
 * first answer contradicted its cookie: true when it should reload, false when
 * the same pair already reloaded this tab moments ago.
 *
 * When the tab's storage cannot be read or written the answer is false. A tab
 * that cannot remember would otherwise reload for as long as its cookie stays
 * stuck, and a page that never finishes loading is worse than the rare race
 * the reload closes.
 */
export function createMismatchReloadGuard(
  storage: () => Storage | null,
  now: () => number = Date.now,
): (hint: string, answered: string | null) => boolean {
  return (hint, answered) => {
    try {
      const store = storage();
      if (store === null) return false;

      const at = now();
      const previous = readMarker(store.getItem(MISMATCH_RELOAD_KEY));
      const repeat =
        previous !== null &&
        previous.hint === hint &&
        previous.answered === answered &&
        at - previous.at >= 0 &&
        at - previous.at < MISMATCH_RELOAD_TTL_MS;

      const marker: Marker = { hint, answered, at };
      store.setItem(MISMATCH_RELOAD_KEY, JSON.stringify(marker));
      return !repeat;
    } catch {
      return false;
    }
  };
}
