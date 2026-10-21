"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";

import { openConfirm } from "@/features/ui/confirm-sheet";
import { getUiState, type SheetHandle } from "@/features/ui/sheet-store";

/** The `history.state` key that marks an entry as one a guard added. */
export const GUARD_ENTRY = "cyclefitGuardEntry";

/**
 * How long after a Discard the page may still be on screen before the guard
 * takes it that the way out did not happen (a Back with nowhere to go, a
 * navigation that failed) and starts asking again.
 */
const LEAVE_GRACE_MS = 400;

/** The question's body for the cycle editor, which is what the guard was written for. */
const PLAN_BODY =
  "This plan has changes that are not saved. If you leave now they are lost.";

let documentId: string | null = null;

/**
 * Names this document, so an entry it wrote can be told from one an earlier
 * document wrote at the same address. A reload keeps the history entries and
 * their state but starts a new document, and the entry behind a reloaded page
 * belongs to the document that is gone: stepping back onto it is a full
 * navigation, not the quiet step over a leftover that it is within one document.
 */
export function guardDocumentId(): string {
  documentId ??=
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return documentId;
}

/** Whether this entry is one this document's guard added. */
function isOwnGuardEntry(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as Record<string, unknown>)[GUARD_ENTRY] === guardDocumentId()
  );
}

/** The current entry's state with the router's own marks and ours. */
function taggedState(): Record<string, unknown> {
  const current: unknown = window.history.state;
  const base =
    typeof current === "object" && current !== null
      ? (current as Record<string, unknown>)
      : {};
  return { ...base, [GUARD_ENTRY]: guardDocumentId() };
}

/** One more entry at the current address, carrying the router's own marks and ours. */
function pushGuardEntry(): void {
  window.history.pushState(taggedState(), "", window.location.href);
}

/** The entry history is on now, tagged again after something rewrote its state. */
function tagCurrentEntry(): void {
  window.history.replaceState(taggedState(), "", window.location.href);
}

/**
 * How many entries of this app lie behind the current one, when the browser can
 * say. The Navigation API counts the app's own contiguous entries, so it is not
 * thrown by entries of other sites or a launcher's hidden one the way the
 * whole-tab `history.length` is.
 */
function entriesBehind(): number {
  const navigation = (
    window as { navigation?: { currentEntry?: { index?: number } | null } }
  ).navigation;
  const index = navigation?.currentEntry?.index;
  return typeof index === "number" && index >= 0 ? index : window.history.length - 1;
}

/**
 * Asks before a screen with unsaved edits is left, by any way out the browser
 * offers: a link inside the app (the back chevron, the tab bar), the browser's
 * Back button, and closing, reloading or leaving the tab.
 *
 * The App Router has no navigation event to veto, so each way is caught where
 * it can be:
 *
 * - **Links** are caught in the capture phase at the document, before the
 *   router's own click handler sees them. A same-origin link to another page is
 *   held and put to the question; one that opens elsewhere, downloads, or is
 *   clicked with a modifier key is the browser's business and is left alone.
 * - **Back** cannot be cancelled, so while there are edits one extra history
 *   entry sits in front of the page. Back lands on that entry, which is the
 *   same URL and changes nothing on screen; the guard puts the entry back and
 *   asks. Discard then steps over both entries, or replaces the page with Today
 *   when there is no history behind it to step to (a draft opened cold from a
 *   notification or a new tab). The entry is tagged in `history.state` with
 *   the id of the document that wrote it, so one left behind — after the edits
 *   were saved, or after any push the screen made itself — is stepped over
 *   silently the next time Back lands on it, and a clean page still leaves in one
 *   Back. The router rewrites the state of the entry it is already on when the
 *   screen saves in place, so the tag is put back after each render while the
 *   entry is in front of the page. An entry another document tagged (the page was
 *   reloaded since) is left alone: what lies behind it is not this document's.
 * - **Leaving the document** is the browser's own `beforeunload` prompt, whose
 *   wording is not ours to set.
 *
 * Programmatic `router.push` calls made by the screen itself (after a save, a
 * start or a discard) are not intercepted: they are the screen finishing, not
 * someone walking away from it.
 *
 * It returns `release()`, for a way out the lifter has already been asked about
 * by another question (signing out). It stops the guard asking, including the
 * browser's own prompt on the document that is about to be replaced, and hands
 * back a function that starts the guard again for when that way out fails and
 * the page stays.
 */
export function useUnsavedGuard(
  unsaved: boolean,
  /** What the question says is at stake; the plan editor's wording by default. */
  copy: { body: string } = { body: PLAN_BODY },
): () => () => void {
  const router = useRouter();
  const unsavedRef = useRef(unsaved);
  const bodyRef = useRef(copy.body);
  /**
   * Set while a Discard is on its way out, so nothing asks a second time. It
   * clears itself if the page is still here a moment later.
   */
  const leaving = useRef(false);
  const leavingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The question on screen, if any: Back or a second tap must not stack another. */
  const question = useRef<SheetHandle | null>(null);
  /** Whether the extra history entry is currently in front of this page. */
  const sentinel = useRef(false);
  /** The address the extra entry was added at, which a re-tag must still be on. */
  const sentinelHref = useRef("");
  const arrived = useRef(false);

  const release = useCallback((): (() => void) => {
    if (leavingTimer.current !== null) clearTimeout(leavingTimer.current);
    leavingTimer.current = null;
    leaving.current = true;
    return () => {
      leaving.current = false;
    };
  }, []);

  useEffect(() => {
    // Once per mount: a development double-invoke must not step back twice.
    if (arrived.current) return;
    arrived.current = true;

    // Arriving on an entry this document tagged, with nothing to lose: it is a
    // leftover of an earlier visit, and the page is only the same address again.
    // An entry tagged by another document (before a reload) is not stepped over:
    // what lies behind it is that document's, and going there is a full load.
    if (isOwnGuardEntry(window.history.state) && !unsavedRef.current) {
      window.history.back();
    }
  }, []);

  useEffect(() => {
    bodyRef.current = copy.body;
  }, [copy.body]);

  useEffect(() => {
    unsavedRef.current = unsaved;
    if (unsaved && !sentinel.current) {
      pushGuardEntry();
      sentinel.current = true;
      sentinelHref.current = window.location.href;
    }
  }, [unsaved]);

  // The router rewrites the current entry's state on a push or refresh to the
  // address it is already at, which drops the tag. An entry that is no longer
  // tagged would be taken for an ordinary one and need a second Back to cross,
  // so it is tagged again after every render while the extra entry is in front
  // of the page and the address has not changed.
  useEffect(() => {
    if (
      sentinel.current &&
      window.location.href === sentinelHref.current &&
      !isOwnGuardEntry(window.history.state)
    ) {
      tagCurrentEntry();
    }
  });

  useEffect(() => {
    const asking = (): boolean => {
      const open = question.current;
      return open !== null && getUiState().sheets.some((sheet) => sheet.id === open.id);
    };

    const ask = (discard: () => void): void => {
      if (asking()) return;
      question.current = openConfirm({
        title: "Leave without saving?",
        body: bodyRef.current,
        confirmLabel: "Discard changes",
        cancelLabel: "Keep editing",
        testId: "unsaved-guard",
        danger: true,
        onConfirm: () => {
          leaving.current = true;
          if (leavingTimer.current !== null) clearTimeout(leavingTimer.current);
          leavingTimer.current = setTimeout(() => {
            leavingTimer.current = null;
            leaving.current = false;
          }, LEAVE_GRACE_MS);
          discard();
        },
      });
    };

    /** Over the sentinel and the page itself, or to Today when nothing is behind. */
    const discardBack = (): void => {
      if (entriesBehind() >= 2) window.history.go(-2);
      else router.replace("/today");
    };

    const onClick = (event: MouseEvent): void => {
      if (!unsavedRef.current || leaving.current) return;
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const anchor =
        event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.hasAttribute("download")) return;
      if (anchor.target !== "" && anchor.target !== "_self") return;

      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin) return;
      if (
        destination.pathname === window.location.pathname &&
        destination.search === window.location.search
      )
        return;

      event.preventDefault();
      event.stopPropagation();
      ask(() =>
        router.push(`${destination.pathname}${destination.search}${destination.hash}`),
      );
    };

    const onPopState = (): void => {
      if (leaving.current) return;

      if (!sentinel.current) {
        // Landed on an entry this document's guard left behind.
        if (isOwnGuardEntry(window.history.state) && !unsavedRef.current) {
          window.history.back();
        }
        return;
      }
      // Back always consumes the extra entry.
      sentinel.current = false;

      if (!unsavedRef.current) {
        // Nothing to lose any more: carry on to where Back was headed.
        window.history.back();
        return;
      }

      pushGuardEntry();
      sentinel.current = true;
      ask(discardBack);
    };

    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!unsavedRef.current || leaving.current) return;
      event.preventDefault();
      // Older engines show the prompt only when a value is set.
      event.returnValue = "";
    };

    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (leavingTimer.current !== null) clearTimeout(leavingTimer.current);
    };
  }, [router]);

  return release;
}
