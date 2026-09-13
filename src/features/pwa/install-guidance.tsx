"use client";

import { useCallback, useSyncExternalStore, type CSSProperties } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/controls";

import { isIos, useDisplayMode } from "./platform";

/**
 * Add-to-Home-Screen guidance (PWA.md §4).
 *
 * iOS Safari has no `beforeinstallprompt`, so there is no way to trigger the
 * install — the app has to explain it. This matters more than it looks: a
 * bookmarked Safari tab gets none of the installed-PWA storage exemptions
 * (PWA.md §3), so an uninstalled user's offline logs are not eviction-safe.
 *
 * Shown once per device, re-openable from Settings, never nagged.
 *
 * Visibility comes from `useSyncExternalStore` rather than an effect: it is
 * derived from browser-only state (display mode and localStorage) that the
 * server cannot know, and this hook is the supported way to read that without
 * a hydration mismatch or a setState-in-effect cascade.
 */

/**
 * The flag that keeps this card quiet, also written by the install walkthrough:
 * someone who has just been walked through the steps does not need the card.
 */
export const DISMISSED_KEY = "cyclefit:a2hs-dismissed";

// Re-exported because the card was where the detection lived; it now sits in
// `platform.ts` beside the walkthrough's own checks.
export { isIos } from "./platform";

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // A second tab (or the app being installed mid-session) changes the answer.
  window.addEventListener("storage", listener);

  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

function isDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === "1";
  } catch {
    // Private mode or blocked storage. Showing the hint is the better failure:
    // an uninstalled user needs it more than an installed one is annoyed by it.
    return false;
  }
}

/** The server cannot read localStorage, so it renders nothing. */
function getServerSnapshot(): boolean {
  return true;
}

const TILE_TINT = { "--tint": "var(--blue)" } as CSSProperties;

export function InstallGuidance({ forceOpen = false }: { forceOpen?: boolean }) {
  const displayMode = useDisplayMode();
  const dismissed = useSyncExternalStore(subscribe, isDismissed, getServerSnapshot);
  const shouldShow = displayMode === "browser" && !dismissed;

  const dismiss = useCallback(() => {
    try {
      window.localStorage.setItem(DISMISSED_KEY, "1");
    } catch {
      // Nothing to do — the hint simply reappears next launch.
    }
    notify();
  }, []);

  // `forceOpen` is how Settings re-opens the guidance on demand.
  if (!forceOpen && !shouldShow) return null;

  return (
    <aside className="card" data-testid="install-guidance">
      <div className="row" style={{ gap: 10, marginBottom: 8 }}>
        <span className="lrow-i" style={TILE_TINT}>
          <Icon name="download" />
        </span>
        <div className="t-head">Install CycleFit</div>
      </div>

      <InstallInstructions ios={isIos()} />

      <Button onClick={dismiss} data-testid="dismiss-install-guidance">
        Got it
      </Button>
    </aside>
  );
}

/**
 * The steps themselves, without the card around them.
 *
 * Shared with the Settings sheet (`install-help-sheet.tsx`), which re-opens the
 * same explanation on demand — the card here hides itself once dismissed, and
 * the explanation has to outlive that.
 *
 * `ios` is passed in rather than read here so the caller decides how it learned
 * the answer: this card only ever renders after hydration, while the sheet
 * reads it through `usePlatform`.
 */
export function InstallInstructions({ ios }: { ios: boolean }) {
  if (ios) {
    return (
      <p className="muted small" style={{ marginBottom: 12 }}>
        Tap the Share button, then <strong>Add to Home Screen</strong>. Running from the
        Home Screen is what lets your workouts survive with no signal at the gym &mdash;
        a Safari tab doesn&rsquo;t get the same guarantees.
      </p>
    );
  }

  return (
    <p className="muted small" style={{ marginBottom: 12 }}>
      Install CycleFit from your browser&rsquo;s menu (look for &ldquo;Install&rdquo; or
      &ldquo;Add to Home Screen&rdquo;) so it opens like an app and works offline.
    </p>
  );
}
