import type { Metadata } from "next";

import { FortnightMark } from "@/components/nx/fortnight-mark";

export const metadata: Metadata = { title: "Offline" };

/**
 * Offline fallback document (PWA.md §2 "Offline fallback route").
 *
 * Served for document requests the service worker cannot fulfil. It is
 * deliberately static and deliberately NOT a replacement for the logger:
 * `/today` and `/workout/[sessionId]` have their own precached shells that
 * hydrate from Dexie (Phase 3). This page is for everything else.
 *
 * Fully self-contained — no data fetching, or it could not render offline. The
 * mark is plain SVG drawn from the world's tokens, so it needs nothing either.
 */
export default function OfflinePage() {
  return (
    <main className="nx-page nx-entry nx-offline">
      <header className="nx-entry-head">
        <FortnightMark />
        <h1>You&rsquo;re offline</h1>
        <p className="nx-entry-lead">
          This screen needs a connection. Your workout logging doesn&rsquo;t — open
          Today and keep training; everything you log is saved on your phone and syncs
          when you&rsquo;re back online.
        </p>
      </header>
      {/*
        The world's own primary button, drawn on a link: the one control an
        offline user has should read as the app it sends them back to.
      */}
      <a href="/today" className="nx-btn w-full" data-variant="primary">
        Go to Today
      </a>
    </main>
  );
}
