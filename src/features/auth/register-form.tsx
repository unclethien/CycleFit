/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Login.jsx, the RegisterSheet: name field, invite code
 * field shown only when the instance is invite-only, and the passkey button),
 * licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: a route instead of a
 * sheet so the invite link can land on it, and the first user of an instance
 * registers freely as its administrator.
 */
"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { Button, TextField } from "@/components/controls";
import { Icon } from "@/components/icon";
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
    <main className="page auth">
      <div className="auth-mark" aria-hidden="true">
        <Icon name="dumbbell" />
      </div>
      <h1>{mode.data?.bootstrap ? "Set up CycleFit" : "Create your account"}</h1>
      <p className="muted lead">
        {mode.data?.bootstrap
          ? "You're the first user, so this account administers the instance."
          : "Pick a name, then confirm with your device's unlock. The passkey stays on the device — no password needed."}
      </p>

      <div className="q">
        <label className="lbl" htmlFor="display-name">
          Your name
        </label>
        <TextField
          id="display-name"
          type="text"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          autoComplete="name"
          maxLength={80}
          data-testid="display-name-input"
        />
      </div>

      {needsInvite ? (
        <div className="q">
          <label className="lbl" htmlFor="invite-code">
            Invite code
          </label>
          <TextField
            id="invite-code"
            type="text"
            className="code"
            value={inviteToken}
            onChange={(event) => setInviteToken(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            data-testid="invite-input"
          />
          <span className="dim small">
            Registration is invite-only on this instance — enter the code you were
            given.
          </span>
        </div>
      ) : null}

      <Button
        variant="primary"
        icon="sparkles"
        onClick={() => void handleRegister()}
        disabled={!canSubmit}
        data-testid="register-button"
      >
        {ceremony.pending ? "Waiting for passkey…" : "Create passkey"}
      </Button>

      {ceremony.error ? (
        <p role="alert" data-testid="auth-error" className="small err field-err">
          {ceremony.error}
        </p>
      ) : null}

      <p className="dim small foot">
        Already set up? <Link href="/login">Sign in</Link>.
      </p>
    </main>
  );
}
