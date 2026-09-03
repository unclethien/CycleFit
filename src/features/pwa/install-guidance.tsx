"use client";

import { useCallback, useSyncExternalStore, type CSSProperties } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/controls";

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

const DISMISSED_KEY = "cyclefit:a2hs-dismissed";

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

function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    // iOS Safari predates the display-mode media query for installed apps and
    // reports this non-standard flag instead.
    ("standalone" in window.navigator &&
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true)
  );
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

function getSnapshot(): boolean {
  return !isStandalone() && !isDismissed();
}

/** The server cannot know the display mode, so it renders nothing. */
function getServerSnapshot(): boolean {
  return false;
}

/**
 * True for the Safari family that has no `beforeinstallprompt` and installs via
 * the Share sheet.
 *
 * The user-agent test alone misses the iPad: since iPadOS 13, Safari requests
 * desktop sites by default and reports a Macintosh UA, so an iPad would fall
 * through to the generic "look in your browser menu" copy and be told to find a
 * menu item that is not there. A real Mac reports `maxTouchPoints` 0 — a
 * trackpad is not a touch screen — so pairing the two separates them.
 */
export function isIos(): boolean {
  if (typeof window === "undefined") return false;

  const ua = window.navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(ua)) return true;

  return /macintosh/i.test(ua) && window.navigator.maxTouchPoints > 1;
}

const TILE_TINT = { "--tint": "var(--blue)" } as CSSProperties;

export function InstallGuidance({ forceOpen = false }: { forceOpen?: boolean }) {
  const shouldShow = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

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

      {isIos() ? (
        <p className="muted small" style={{ marginBottom: 12 }}>
          Tap the Share button, then <strong>Add to Home Screen</strong>. Running from
          the Home Screen is what lets your workouts survive with no signal at the gym —
          a Safari tab doesn&rsquo;t get the same guarantees.
        </p>
      ) : (
        <p className="muted small" style={{ marginBottom: 12 }}>
          Install CycleFit from your browser&rsquo;s menu (look for
          &ldquo;Install&rdquo; or &ldquo;Add to Home Screen&rdquo;) so it opens like an
          app and works offline.
        </p>
      )}

      <Button onClick={dismiss} data-testid="dismiss-install-guidance">
        Got it
      </Button>
    </aside>
  );
}
