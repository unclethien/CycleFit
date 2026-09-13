"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { Button, TextField } from "@/components/controls";
import { PasswordField } from "@/features/auth/password-field";
import { usePasskeyCeremony } from "@/features/auth/use-passkey-ceremony";
import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import type { SessionUser } from "@/server/auth/session";

/**
 * The way back to a parked queue.
 *
 * Every CycleFit account has a username and a password; a passkey is optional
 * and added later from Settings. Offering only the passkey ceremony here left
 * password-only users with queued workouts and no action that could release
 * them, so both doors are open and both end in the SAME check.
 *
 * That check is the whole point of the screen: authenticating proves who is
 * signed in NOW, and the queue belongs to whoever created it. The typed
 * username is never evidence of ownership — the session endpoint is asked, and
 * its answer is compared with the queue's owner. A different person resuming on
 * a shared phone must halt the old engine, not drain it under their session.
 */

type ReauthenticationPromptProps = {
  queueOwnerId: string;
  engine: SyncEngine;
  required: boolean;
  pendingCount: number;
  onIdentityMismatch: () => void;
  onIdentityConfirmed: () => void;
};

/** What a completed step is allowed to act on. */
type Method = "passkey" | "password";

const UNVERIFIED =
  "CycleFit could not verify the signed-in account. Your changes are still waiting.";

const MISMATCH: Record<Method, string> = {
  passkey:
    "That passkey belongs to a different account. Nothing was synced. Sign in with the account that created these changes.",
  password:
    "That account is different. Nothing was synced. Sign in with the account that created these changes.",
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

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identityMismatch, setIdentityMismatch] = useState(false);

  /**
   * The attempt's own generation and the owner it was started for.
   *
   * Both steps are awaits, and either can resolve after the user has pressed
   * the other button, closed the screen or been replaced by a different signed-
   * in account. A late completion that resumed the engine would deliver one
   * person's queued workouts under another person's session, so every
   * continuation re-checks before it touches state, the query cache or the
   * engine.
   */
  const attemptRef = useRef(0);
  const ownerRef = useRef(queueOwnerId);
  const mountedRef = useRef(true);

  useEffect(() => {
    ownerRef.current = queueOwnerId;
  }, [queueOwnerId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function stillCurrent(attempt: number, owner: string): boolean {
    return (
      mountedRef.current && attemptRef.current === attempt && ownerRef.current === owner
    );
  }

  /**
   * The shared continuation: ask who is signed in, and resume only for the
   * account the queue belongs to.
   *
   * One function for both doors on purpose. Two copies of an ownership
   * comparison is how one of them eventually stops being made.
   */
  async function verifyOwnerAndResume(
    attempt: number,
    owner: string,
    method: Method,
  ): Promise<void> {
    setChecking(true);

    try {
      const session = await fetchJson<{ user: SessionUser | null }>(
        "/api/auth/session",
      );

      if (!stillCurrent(attempt, owner)) return;

      queryClient.setQueryData(authKeys.session(), session);

      if (session.user === null) {
        setError(UNVERIFIED);
        return;
      }

      if (session.user.id !== owner) {
        onIdentityMismatch();
        setIdentityMismatch(true);
        setError(MISMATCH[method]);
        return;
      }

      onIdentityConfirmed();
      await engine.markReauthenticated();
    } catch {
      if (!stillCurrent(attempt, owner)) return;
      setError(UNVERIFIED);
    } finally {
      if (stillCurrent(attempt, owner)) setChecking(false);
    }
  }

  /**
   * Starts an attempt, retiring any earlier one.
   *
   * `authenticate` returns false for a cancelled ceremony or refused
   * credentials; in both cases nothing is verified and the queue stays exactly
   * where it was.
   */
  async function attempt(
    method: Method,
    authenticate: () => Promise<boolean>,
  ): Promise<void> {
    const generation = ++attemptRef.current;
    const owner = ownerRef.current;

    setError(null);
    setIdentityMismatch(false);
    setSigningIn(true);

    let authenticated = false;
    try {
      authenticated = await authenticate();
    } finally {
      if (stillCurrent(generation, owner)) setSigningIn(false);
    }

    if (!authenticated || !stillCurrent(generation, owner)) return;

    await verifyOwnerAndResume(generation, owner, method);
  }

  async function signInWithPassword(): Promise<boolean> {
    try {
      await fetchJson<{ ok: true }>("/api/auth/password/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Sign-in failed.");
      return false;
    }
  }

  const busy = signingIn || ceremony.pending || checking;

  function onPasswordSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (busy) return;
    void attempt("password", signInWithPassword);
  }

  return (
    <section
      aria-labelledby="sync-reauthentication-title"
      className="card reauth"
      data-testid="reauthentication-prompt"
    >
      <h2 id="sync-reauthentication-title">Sign in to sync changes</h2>
      <p className="muted small">
        {pendingCount} {pendingCount === 1 ? "change is" : "changes are"} safe on this
        device. Sign in with the same account to sync{" "}
        {pendingCount === 1 ? "it" : "them"}.
      </p>

      <form onSubmit={onPasswordSubmit} data-testid="reauthenticate-password-form">
        <div className="q">
          <label className="lbl" htmlFor="reauth-username">
            Username
          </label>
          <TextField
            id="reauth-username"
            type="text"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={32}
            data-testid="reauth-username-input"
          />
        </div>

        <div className="q">
          <label className="lbl" htmlFor="reauth-password">
            Password
          </label>
          <PasswordField
            id="reauth-password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            testId="reauth-password-input"
          />
        </div>

        <Button
          variant="primary"
          icon="person"
          type="submit"
          disabled={busy}
          data-testid="reauthenticate-password"
        >
          {signingIn ? "Signing in…" : checking ? "Checking account…" : "Sign in"}
        </Button>
      </form>

      <p className="dim small reauth-or">or</p>

      <Button
        icon="key"
        onClick={() => void attempt("passkey", ceremony.authenticate)}
        disabled={busy}
        data-testid="reauthenticate-sync"
      >
        {ceremony.pending
          ? "Waiting for passkey…"
          : identityMismatch
            ? "Try another passkey"
            : "Sign in with passkey"}
      </Button>

      {ceremony.error || error ? (
        <p className="small err" role="alert" data-testid="reauthentication-error">
          {error ?? ceremony.error}
        </p>
      ) : null}
    </section>
  );
}
