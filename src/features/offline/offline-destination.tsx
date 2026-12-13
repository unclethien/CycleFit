"use client";

import { useSyncExternalStore } from "react";

/**
 * The places that only load online, by the first segment of their address, in
 * the words the app already uses for them. A closed list: an address not on it
 * gets the generic sentence, and the address itself is never shown, because the
 * offline page cannot vouch for anything typed or linked into the bar.
 */
const DESTINATIONS: Readonly<Record<string, string>> = {
  plan: "Plan",
  library: "Library",
  history: "History",
  stats: "Stats",
  settings: "Settings",
  coach: "Coach",
  inspiration: "Inspiration",
  review: "Cycle review",
};

/** The place an address belongs to, or null when it is not one on the list. */
export function offlineDestinationFor(pathname: string): string | null {
  const segment = pathname.split("/")[1] ?? "";
  return Object.hasOwn(DESTINATIONS, segment) ? DESTINATIONS[segment]! : null;
}

const subscribeToNothing = () => () => {};

/**
 * The offline page's first sentence, naming where the lifter was going.
 *
 * The service worker serves one precached copy of the page for every address
 * that needs a connection, so the address is still the one asked for and is
 * read here, on the device. The static render has no address and says the
 * generic sentence, which is also what hydration starts from.
 */
export function OfflineDestination() {
  const destination = useSyncExternalStore(
    subscribeToNothing,
    () => offlineDestinationFor(window.location.pathname),
    () => null,
  );
  return (
    <span data-testid="offline-destination">
      {destination ?? "This screen"} needs a connection, but logging a workout does not.
    </span>
  );
}
