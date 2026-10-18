"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { openConfirm } from "@/features/ui/confirm-sheet";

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
 *   asks. Discard then steps over both entries. An entry left behind after the
 *   edits were saved is stepped over silently, so a clean page still leaves in
 *   one Back.
 * - **Leaving the document** is the browser's own `beforeunload` prompt, whose
 *   wording is not ours to set.
 *
 * Programmatic `router.push` calls made by the screen itself (after a save, a
 * start or a discard) are not intercepted: they are the screen finishing, not
 * someone walking away from it.
 */
export function useUnsavedGuard(unsaved: boolean): void {
  const router = useRouter();
  const unsavedRef = useRef(unsaved);
  /** Set once the person has said to discard, so nothing asks a second time. */
  const leaving = useRef(false);
  /** Whether the extra history entry is currently in front of this page. */
  const sentinel = useRef(false);

  useEffect(() => {
    unsavedRef.current = unsaved;
    if (unsaved && !sentinel.current) {
      window.history.pushState(window.history.state, "", window.location.href);
      sentinel.current = true;
    }
  }, [unsaved]);

  useEffect(() => {
    const ask = (discard: () => void): void => {
      openConfirm({
        title: "Leave without saving?",
        body: "This plan has changes that are not saved. If you leave now they are lost.",
        confirmLabel: "Discard changes",
        cancelLabel: "Keep editing",
        testId: "unsaved-guard",
        danger: true,
        onConfirm: () => {
          leaving.current = true;
          discard();
        },
      });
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
      if (leaving.current || !sentinel.current) return;
      // Back always consumes the extra entry.
      sentinel.current = false;

      if (!unsavedRef.current) {
        // Nothing to lose any more: carry on to where Back was headed.
        window.history.back();
        return;
      }

      window.history.pushState(window.history.state, "", window.location.href);
      sentinel.current = true;
      ask(() => window.history.go(-2));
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
    };
  }, [router]);
}
