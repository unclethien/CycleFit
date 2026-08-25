"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import { InstallGuidance } from "@/features/pwa/install-guidance";
import type { SessionUser } from "@/server/auth/session";

/**
 * Today screen — Phase 1 shell.
 *
 * A CLIENT route on purpose (FRONTEND_DATA_ARCHITECTURE.md §1): the MVP-critical
 * scenario is force-quit → airplane mode → cold open, and a Server Component
 * cannot produce HTML without the server. The service worker precaches this
 * shell (PWA.md §2) so the cold open renders; Phase 3 fills it in from the
 * Dexie snapshot before the network is consulted.
 *
 * Phase 1 only proves the shell renders and the session resolves. There is no
 * workout to show yet.
 */
export function TodayScreen() {
  const session = useQuery({
    queryKey: authKeys.session(),
    queryFn: () => fetchJson<{ user: SessionUser | null }>("/api/auth/session"),
    // Offline this rejects, and that is expected rather than an error state to
    // shout about — the shell must still render.
    retry: false,
  });

  const offline = session.isError;

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-10">
      <header className="flex items-baseline justify-between">
        <h1 className="text-2xl font-semibold">Today</h1>
        <nav className="flex items-center gap-4 text-sm">
          <Link href="/library" className="underline" data-testid="library-link">
            Library
          </Link>
          <Link
            href="/settings/security"
            className="text-[var(--color-ink-muted)] underline"
          >
            Settings
          </Link>
        </nav>
      </header>

      {offline ? (
        <p
          className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3 text-sm text-[var(--color-ink-muted)]"
          data-testid="today-offline-notice"
        >
          Offline — showing the last version saved on this device.
        </p>
      ) : null}

      {session.isPending ? (
        <p className="text-[var(--color-ink-muted)]">Loading…</p>
      ) : null}

      {session.data?.user ? (
        <p data-testid="today-greeting">
          Signed in as{" "}
          <span className="font-medium">{session.data.user.displayName}</span>.
        </p>
      ) : null}

      {!session.isPending && !offline && !session.data?.user ? (
        <p>
          <Link href="/login" className="underline">
            Sign in
          </Link>{" "}
          to start training.
        </p>
      ) : null}

      <InstallGuidance />

      <section
        className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-6"
        data-testid="today-shell"
      >
        <h2 className="text-lg font-medium">No cycle yet</h2>
        <p className="mt-2 text-sm text-[var(--color-ink-muted)]">
          Your first 14-day cycle is generated during onboarding, which arrives in Phase
          3. This screen is the offline-capable shell it will fill.
        </p>
      </section>
    </main>
  );
}
