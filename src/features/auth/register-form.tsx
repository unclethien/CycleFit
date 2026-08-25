"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";

import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import { usePasskeyCeremony } from "./use-passkey-ceremony";

/**
 * Account creation.
 *
 * Two modes (validation decision 2026-08-24): the very first user of an
 * instance registers freely; everyone after needs an invite token, which
 * normally arrives in the URL from an admin-generated link.
 */
export function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const ceremony = usePasskeyCeremony();

  const [displayName, setDisplayName] = useState("");
  const [inviteToken, setInviteToken] = useState(searchParams.get("invite") ?? "");

  const mode = useQuery({
    queryKey: authKeys.registrationMode(),
    queryFn: () => fetchJson<{ bootstrap: boolean }>("/api/auth/registration-mode"),
  });

  const needsInvite = mode.data ? !mode.data.bootstrap : false;
  const canSubmit =
    displayName.trim().length > 0 &&
    (!needsInvite || inviteToken.trim().length > 0) &&
    !ceremony.pending &&
    !mode.isPending;

  async function handleRegister() {
    const created = await ceremony.register({
      displayName: displayName.trim(),
      ...(needsInvite ? { inviteToken: inviteToken.trim() } : {}),
    });

    if (created) {
      router.push("/today");
      router.refresh();
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-6">
      <div>
        <h1 className="text-2xl font-semibold">
          {mode.data?.bootstrap ? "Set up CycleFit" : "Create your account"}
        </h1>
        <p className="mt-2 text-sm text-[var(--color-ink-muted)]">
          {mode.data?.bootstrap
            ? "You're the first user, so this account administers the instance."
            : "Registration is invite-only on this instance."}
        </p>
      </div>

      <label className="flex flex-col gap-2">
        <span className="text-sm">Your name</span>
        <input
          type="text"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          autoComplete="name"
          maxLength={80}
          data-testid="display-name-input"
          className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
        />
      </label>

      {needsInvite ? (
        <label className="flex flex-col gap-2">
          <span className="text-sm">Invite code</span>
          <input
            type="text"
            value={inviteToken}
            onChange={(event) => setInviteToken(event.target.value)}
            data-testid="invite-input"
            className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3 font-mono text-sm"
          />
        </label>
      ) : null}

      <button
        type="button"
        onClick={handleRegister}
        disabled={!canSubmit}
        data-testid="register-button"
        className="rounded-lg bg-[var(--color-accent)] px-5 py-3 font-medium text-[var(--color-accent-ink)] disabled:opacity-60"
      >
        {ceremony.pending ? "Waiting for passkey…" : "Create passkey"}
      </button>

      {ceremony.error ? (
        <p
          role="alert"
          data-testid="auth-error"
          className="text-sm text-[var(--color-danger)]"
        >
          {ceremony.error}
        </p>
      ) : null}

      <p className="text-sm text-[var(--color-ink-muted)]">
        Already set up?{" "}
        <Link href="/login" className="underline">
          Sign in
        </Link>
        .
      </p>
    </main>
  );
}
