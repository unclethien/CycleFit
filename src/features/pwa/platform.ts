import { useSyncExternalStore } from "react";

/**
 * What the app is running inside, and how it was launched.
 *
 * Both questions are browser-only: the server renders the same HTML for an
 * installed iPhone and a desktop tab, so every answer here has a third value
 * for "the server cannot know yet". The hooks below carry that through
 * `useSyncExternalStore`, which is the supported way to read a client-only
 * fact without a hydration mismatch or a setState-in-effect cascade.
 */

const STANDALONE_QUERY = "(display-mode: standalone)";

/** How the document was launched; `unknown` while rendering on the server. */
export type DisplayMode = "standalone" | "browser" | "unknown";

/** Which install instructions a device needs; `unknown` on the server. */
export type Platform = "ios" | "android" | "other" | "unknown";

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

/** True for the Chrome-on-Android family, which does fire `beforeinstallprompt`. */
export function isAndroid(): boolean {
  if (typeof window === "undefined") return false;

  return /android/i.test(window.navigator.userAgent);
}

/** True when the document was launched from the Home Screen rather than a tab. */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;

  return (
    window.matchMedia(STANDALONE_QUERY).matches ||
    // iOS Safari predates the display-mode media query for installed apps and
    // reports this non-standard flag instead.
    ("standalone" in window.navigator &&
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true)
  );
}

function subscribeDisplayMode(listener: () => void): () => void {
  // Installing the app mid-session changes the answer without a navigation.
  const query = window.matchMedia(STANDALONE_QUERY);
  query.addEventListener("change", listener);

  return () => {
    query.removeEventListener("change", listener);
  };
}

function displayModeSnapshot(): DisplayMode {
  return isStandalone() ? "standalone" : "browser";
}

function serverDisplayMode(): DisplayMode {
  return "unknown";
}

/** Whether this document is the installed app, re-read when that changes. */
export function useDisplayMode(): DisplayMode {
  return useSyncExternalStore(
    subscribeDisplayMode,
    displayModeSnapshot,
    serverDisplayMode,
  );
}

/** The user agent never changes within a document, so there is nothing to watch. */
function subscribePlatform(): () => void {
  return () => undefined;
}

function platformSnapshot(): Platform {
  if (isIos()) return "ios";
  if (isAndroid()) return "android";
  return "other";
}

function serverPlatform(): Platform {
  return "unknown";
}

/**
 * The device family, read after hydration.
 *
 * Reading the user agent straight out of a render would make the server's HTML
 * and the client's first render disagree; going through the store lets React
 * hydrate the `unknown` markup and then swap in the device's own.
 */
export function usePlatform(): Platform {
  return useSyncExternalStore(subscribePlatform, platformSnapshot, serverPlatform);
}
