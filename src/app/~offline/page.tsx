import type { Metadata } from "next";

export const metadata: Metadata = { title: "Offline" };

/**
 * Offline fallback document (PWA.md §2 "Offline fallback route").
 *
 * Served for document requests the service worker cannot fulfil. It is
 * deliberately static and deliberately NOT a replacement for the logger:
 * `/today` and `/workout/[sessionId]` have their own precached shells that
 * hydrate from Dexie (Phase 3). This page is for everything else.
 *
 * Fully self-contained — no data fetching, or it could not render offline.
 */
export default function OfflinePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 px-6 text-center">
      <h1 className="text-2xl font-semibold">You&rsquo;re offline</h1>
      <p className="text-[var(--color-ink-muted)]">
        This screen needs a connection. Your workout logging doesn&rsquo;t — open Today
        and keep training; everything you log is saved on your phone and syncs when
        you&rsquo;re back online.
      </p>
      {/*
        The system's own primary action, not a hand-built one. A lone 8px radius
        on the one control an offline user has is the kind of drift that makes a
        fallback page read as a different app than the one it sends them back to.
      */}
      <a href="/today" className="btn primary">
        Go to Today
      </a>
    </main>
  );
}
