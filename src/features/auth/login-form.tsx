/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Login.jsx, the centred mark, name, lead and sign-in
 * button), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: no guest or
 * demo path, registration is its own route rather than a sheet because it
 * carries an invite token in the URL, and a passkey is offered beneath the
 * password as a second way in.
 */
"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { Button, TextField } from "@/components/controls";
import { Icon } from "@/components/icon";
import { fetchJson } from "@/lib/query/fetch-json";

import { useAccountCoordinator } from "./account-provider";
import { signInThenReplace } from "./account-transition";
import { PasswordField } from "./password-field";
import { usePasskeyCeremony } from "./use-passkey-ceremony";

/** Where a successful sign-in lands; Today sends a new account on to onboarding. */
const SIGNED_IN_DESTINATION = "/today";

/**
 * Sign-in.
 *
 * Username and password first, because every account has them; the passkey
 * button below is discoverable (resident keys), so it needs no username of its
 * own and the authenticator picks the credential.
 *
 * Nothing is validated here beyond "not empty": the server answers every
 * failure with one message, and a client-side rule that refused a short
 * password would say that the stored one is longer.
 *
 * The credentials sit in a real `<form>` so Enter from either field signs in:
 * a password screen a phone keyboard cannot submit is the one screen where
 * reaching for a button is most awkward. The passkey button is deliberately
 * OUTSIDE it — it is a second door, not a second submit — and the reveal
 * toggle inside `PasswordField` is `type="button"` for the same reason.
 */
export function LoginForm() {
  const coordinator = useAccountCoordinator();
  const ceremony = usePasskeyCeremony();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [passkeyTransition, setPasskeyTransition] = useState(false);

  // Each door is one account transition ending in a fresh document, never a
  // soft navigation: the router cache and anything rendered before the sign-in
  // belong to the session that was here before it.
  const signIn = useMutation({
    mutationFn: (input: { username: string; password: string }) =>
      signInThenReplace(coordinator, SIGNED_IN_DESTINATION, async () => {
        await fetchJson<{ ok: true }>("/api/auth/password/login", {
          method: "POST",
          body: JSON.stringify(input),
        });
        return true;
      }),
  });

  async function handlePasskeySignIn(): Promise<void> {
    setPasskeyTransition(true);
    try {
      await signInThenReplace(
        coordinator,
        SIGNED_IN_DESTINATION,
        ceremony.authenticate,
      );
    } finally {
      setPasskeyTransition(false);
    }
  }

  const busy = signIn.isPending || ceremony.pending || passkeyTransition;

  /**
   * Guarded here and not only by the disabled button: a disabled submit button
   * does not stop Enter from submitting the form it belongs to, so the mutation
   * would fire a second time while the first was still in flight.
   */
  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (busy) return;
    signIn.mutate({ username, password });
  }

  const error = signIn.isError ? signIn.error.message : (ceremony.error ?? null);

  return (
    <main className="page auth">
      <div className="auth-mark" aria-hidden="true">
        <Icon name="dumbbell" />
      </div>
      <h1>CycleFit</h1>
      <p className="muted lead">Sign in to keep training.</p>

      <form onSubmit={handleSubmit} data-testid="signin-form">
        <div className="q">
          <label className="lbl" htmlFor="username">
            Username
          </label>
          <TextField
            id="username"
            type="text"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={32}
            data-testid="username-input"
          />
        </div>

        <div className="q">
          <label className="lbl" htmlFor="password">
            Password
          </label>
          <PasswordField
            id="password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            testId="password-input"
          />
        </div>

        <Button
          variant="primary"
          icon="person"
          type="submit"
          disabled={busy}
          data-testid="signin-button"
        >
          {signIn.isPending ? "Signing in…" : "Sign in"}
        </Button>
      </form>

      <p className="dim small">or</p>

      <Button
        icon="key"
        onClick={() => void handlePasskeySignIn()}
        disabled={busy}
        data-testid="passkey-signin-button"
      >
        {ceremony.pending ? "Waiting for passkey…" : "Sign in with a passkey"}
      </Button>

      {error ? (
        <p role="alert" data-testid="auth-error" className="small err field-err">
          {error}
        </p>
      ) : null}

      <p className="dim small foot">
        Have an invite? <Link href="/register">Create your account</Link>.
      </p>
    </main>
  );
}
