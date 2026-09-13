"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Chrome's deferred install prompt.
 *
 * `beforeinstallprompt` is Chromium-only (PWA.md §5) and fires once, early:
 * the browser offers the page a chance to trigger the install itself, and the
 * offer is lost unless the default is prevented and the event kept. iOS never
 * fires it at all, which is why the walkthrough always carries written steps as
 * well as this button.
 *
 * The listener is registered on mount, so an event that fired before the page
 * hydrated is missed and the written steps are what the user gets. That is the
 * honest failure: showing an Install button with no captured event would do
 * nothing when tapped.
 */

/**
 * Not in lib.dom: the event carries a `prompt()` that shows the browser's own
 * install dialog.
 */
type BeforeInstallPromptEvent = Event & { prompt: () => Promise<unknown> };

export type InstallPrompt = {
  /** True once an event has been captured, i.e. the browser can be asked. */
  available: boolean;
  /** Shows the browser's install dialog; a no-op when nothing was captured. */
  prompt: () => Promise<void>;
};

export function useInstallPrompt(): InstallPrompt {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    function capture(event: Event): void {
      // Without this Chrome shows its own mini-infobar and consumes the event,
      // leaving the button below with nothing to trigger.
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    }

    function installed(): void {
      setDeferred(null);
    }

    window.addEventListener("beforeinstallprompt", capture);
    window.addEventListener("appinstalled", installed);

    return () => {
      window.removeEventListener("beforeinstallprompt", capture);
      window.removeEventListener("appinstalled", installed);
    };
  }, []);

  const prompt = useCallback(async () => {
    if (!deferred) return;

    try {
      await deferred.prompt();
    } catch {
      // The browser refusing to open its own dialog is not something the page
      // can fix, and the written steps still say how to do it by hand.
    } finally {
      // A captured event is single-use: Chrome rejects a second `prompt()` on
      // the same one, so it goes whether the dialog appeared or not.
      setDeferred(null);
    }
  }, [deferred]);

  return { available: deferred !== null, prompt };
}
