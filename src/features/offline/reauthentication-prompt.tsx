"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { usePasskeyCeremony } from "@/features/auth/use-passkey-ceremony";
import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import type { SessionUser } from "@/server/auth/session";

type ReauthenticationPromptProps = {
  queueOwnerId: string;
  engine: SyncEngine;
  required: boolean;
  pendingCount: number;
  onIdentityMismatch: () => void;
  onIdentityConfirmed: () => void;
};

export function ReauthenticationPrompt(props: ReauthenticationPromptProps) {
  if (!props.required) return null;

  return <RequiredReauthenticationPrompt {...props} />;
}

function RequiredReauthenticationPrompt({
  queueOwnerId,
  engine,
  pendingCount,
  onIdentityMismatch,
  onIdentityConfirmed,
}: ReauthenticationPromptProps) {
  const ceremony = usePasskeyCeremony();
  const queryClient = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identityMismatch, setIdentityMismatch] = useState(false);

  async function reauthenticate(): Promise<void> {
    setError(null);
    setIdentityMismatch(false);

    if (!(await ceremony.authenticate())) return;

    setChecking(true);
    try {
      const session = await fetchJson<{ user: SessionUser | null }>(
        "/api/auth/session",
      );
      queryClient.setQueryData(authKeys.session(), session);

      if (session.user === null) {
        setError(
          "CycleFit could not verify the signed-in account. Your changes are still waiting.",
        );
        return;
      }

      if (session.user.id !== queueOwnerId) {
        onIdentityMismatch();
        setIdentityMismatch(true);
        setError(
          "That passkey belongs to a different account. Nothing was synced. Sign in with the account that created these changes.",
        );
        return;
      }

      onIdentityConfirmed();
      await engine.markReauthenticated();
    } catch {
      setError(
        "CycleFit could not verify the signed-in account. Your changes are still waiting.",
      );
    } finally {
      setChecking(false);
    }
  }

  const busy = ceremony.pending || checking;

  return (
    <section
      aria-labelledby="sync-reauthentication-title"
      className="rounded-xl border border-[var(--color-danger)] bg-[var(--color-surface-raised)] px-4 py-4"
      data-testid="reauthentication-prompt"
    >
      <h2 id="sync-reauthentication-title" className="font-medium">
        Sign in to sync changes
      </h2>
      <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
        {pendingCount} {pendingCount === 1 ? "change is" : "changes are"} safe on this
        device. Sign in with the same account to sync{" "}
        {pendingCount === 1 ? "it" : "them"}.
      </p>
      <button
        type="button"
        onClick={() => void reauthenticate()}
        disabled={busy}
        data-testid="reauthenticate-sync"
        className="mt-3 min-h-11 rounded-lg bg-[var(--color-accent)] px-4 font-medium text-[var(--color-accent-ink)] disabled:opacity-60"
      >
        {busy
          ? "Waiting for passkey…"
          : identityMismatch
            ? "Try another passkey"
            : "Sign in with passkey"}
      </button>
      {ceremony.error || error ? (
        <p className="mt-2 text-sm text-[var(--color-danger)]" role="alert">
          {error ?? ceremony.error}
        </p>
      ) : null}
    </section>
  );
}
