"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { fetchJson } from "@/lib/query/fetch-json";
import { inviteKeys, passkeyKeys } from "@/lib/query/keys";
import { usePasskeyCeremony } from "@/features/auth/use-passkey-ceremony";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";

/**
 * /settings/security — passkey management and (for admins) invite links.
 */

type PasskeyRow = {
  id: string;
  label: string | null;
  deviceType: string | null;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
};

type InviteRow = {
  id: string;
  label: string | null;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
};

function formatDate(value: string | null): string {
  if (!value) return "never";
  return new Date(value).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function SecurityScreen({
  displayName,
  isAdmin,
}: {
  displayName: string;
  isAdmin: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const ceremony = usePasskeyCeremony();

  // Shown once, right after creation — the token is not recoverable later.
  const [freshInviteUrl, setFreshInviteUrl] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const passkeys = useQuery({
    queryKey: passkeyKeys.lists(),
    queryFn: () => fetchJson<{ passkeys: PasskeyRow[] }>("/api/settings/passkeys"),
  });

  const invites = useQuery({
    queryKey: inviteKeys.lists(),
    queryFn: () => fetchJson<{ invites: InviteRow[] }>("/api/settings/invites"),
    enabled: isAdmin,
  });

  const rename = useMutation({
    mutationFn: (input: { id: string; label: string }) =>
      fetchJson<{ ok: true }>(`/api/settings/passkeys/${input.id}`, {
        method: "PATCH",
        body: JSON.stringify({ label: input.label }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: passkeyKeys.lists() }),
    onError: (error: Error) => setActionError(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) =>
      fetchJson<{ ok: true }>(`/api/settings/passkeys/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: passkeyKeys.lists() }),
    onError: (error: Error) => setActionError(error.message),
  });

  const createInvite = useMutation({
    mutationFn: () =>
      fetchJson<{ inviteUrl: string }>("/api/settings/invites", {
        method: "POST",
        body: JSON.stringify({}),
      }),
    onSuccess: (data) => {
      setFreshInviteUrl(data.inviteUrl);
      void queryClient.invalidateQueries({ queryKey: inviteKeys.lists() });
    },
    onError: (error: Error) => setActionError(error.message),
  });

  const revokeInvite = useMutation({
    mutationFn: (id: string) =>
      fetchJson<{ ok: true }>(`/api/settings/invites/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inviteKeys.lists() }),
    onError: (error: Error) => setActionError(error.message),
  });

  async function handleAddPasskey() {
    setActionError(null);
    const added = await ceremony.register({ displayName });
    if (added) {
      await queryClient.invalidateQueries({ queryKey: passkeyKeys.lists() });
    }
  }

  async function handleSignOut() {
    await fetch("/api/auth/logout", { method: "POST" });

    /**
     * Stop the drain before leaving.
     *
     * Sign-out is a soft navigation, so the module-level engine outlives it and
     * would keep delivering this user's queued operations under whatever
     * session comes next. Their queue itself is named after them and stays on
     * the device, waiting for them to sign back in.
     */
    resetSyncEngine();

    router.push("/login");
    router.refresh();
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-8 px-6 py-10">
      <header>
        <Link
          href="/settings"
          className="text-sm underline"
          data-testid="settings-back-link"
        >
          ← Settings
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">Security</h1>
        <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
          Signed in as {displayName}
          {isAdmin ? " · administrator" : ""}
        </p>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-medium">Passkeys</h2>

        {passkeys.isPending ? (
          <p className="text-sm text-[var(--color-ink-muted)]">Loading…</p>
        ) : null}

        <ul className="flex flex-col gap-2" data-testid="passkey-list">
          {passkeys.data?.passkeys.map((passkey) => (
            <li
              key={passkey.id}
              className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{passkey.label ?? "Passkey"}</p>
                  <p className="text-xs text-[var(--color-ink-muted)]">
                    Added {formatDate(passkey.createdAt)} · last used{" "}
                    {formatDate(passkey.lastUsedAt)}
                    {passkey.backedUp ? " · synced" : ""}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2 text-sm">
                  <button
                    type="button"
                    onClick={() => {
                      const label = window.prompt(
                        "Name this passkey",
                        passkey.label ?? "",
                      );
                      if (label?.trim()) {
                        rename.mutate({ id: passkey.id, label: label.trim() });
                      }
                    }}
                    className="underline"
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    onClick={() => remove.mutate(passkey.id)}
                    className="text-[var(--color-danger)] underline"
                  >
                    Remove
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>

        <button
          type="button"
          onClick={handleAddPasskey}
          disabled={ceremony.pending}
          data-testid="add-passkey-button"
          className="self-start rounded-lg border border-[var(--color-border-subtle)] px-4 py-2 text-sm disabled:opacity-60"
        >
          {ceremony.pending ? "Waiting for passkey…" : "Add a passkey"}
        </button>

        <p className="text-xs text-[var(--color-ink-muted)]">
          Your last passkey can&rsquo;t be removed — without it you&rsquo;d be locked
          out and would need the break-glass recovery path in the deployment guide.
        </p>
      </section>

      {isAdmin ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-medium">Invites</h2>
          <p className="text-sm text-[var(--color-ink-muted)]">
            Registration is invite-only. Links expire after 7 days and work once.
          </p>

          {freshInviteUrl ? (
            <div
              className="rounded-lg border border-[var(--color-accent)] px-4 py-3"
              data-testid="fresh-invite"
            >
              <p className="text-sm font-medium">
                Copy this now — it isn&rsquo;t shown again:
              </p>
              <code className="mt-2 block break-all font-mono text-xs">
                {freshInviteUrl}
              </code>
            </div>
          ) : null}

          <ul className="flex flex-col gap-2">
            {invites.data?.invites.map((invite) => (
              <li
                key={invite.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
              >
                <div>
                  <p className="text-sm font-medium">{invite.label ?? "Invite"}</p>
                  <p className="text-xs text-[var(--color-ink-muted)]">
                    {invite.usedAt
                      ? `Used ${formatDate(invite.usedAt)}`
                      : `Expires ${formatDate(invite.expiresAt)}`}
                  </p>
                </div>
                {invite.usedAt ? null : (
                  <button
                    type="button"
                    onClick={() => revokeInvite.mutate(invite.id)}
                    className="text-sm text-[var(--color-danger)] underline"
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>

          <button
            type="button"
            onClick={() => createInvite.mutate()}
            disabled={createInvite.isPending}
            data-testid="create-invite-button"
            className="self-start rounded-lg border border-[var(--color-border-subtle)] px-4 py-2 text-sm disabled:opacity-60"
          >
            Create invite link
          </button>
        </section>
      ) : null}

      {actionError ? (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {actionError}
        </p>
      ) : null}

      <button
        type="button"
        onClick={handleSignOut}
        className="self-start text-sm underline"
      >
        Sign out
      </button>
    </main>
  );
}
