"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";

import { Button, FieldError, TextField } from "@/components/nx";
import { FortnightMark } from "@/components/nx/fortnight-mark";
import { fetchJson } from "@/lib/query/fetch-json";

import { useAccountCoordinator } from "./account-provider";
import { signInThenReplace } from "./account-transition";
import { formatLoginError } from "./auth-errors";
import { DeviceClearNotice, type DeviceClearFlag } from "./device-clear-notice";
import { PasswordField } from "./password-field";
import { usePasskeyCeremony } from "./use-passkey-ceremony";

/** Where a successful sign-in lands; Today sends a new account on to onboarding. */
const SIGNED_IN_DESTINATION = "/today";

type LoginField = "username" | "password";

const LOGIN_FIELD_IDS: Record<LoginField, string> = {
  username: "username",
  password: "password",
};

const LOGIN_ERROR_IDS: Record<LoginField, string> = {
  username: "username-error",
  password: "password-error",
};

function clearFieldError<K extends string>(
  errors: Partial<Record<K, string>>,
  field: K,
): Partial<Record<K, string>> {
  if (!(field in errors)) return errors;
  const next = { ...errors };
  delete next[field];
  return next;
}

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
 *
 * `deviceClear` is set only when the sign-out that led here could not confirm
 * that this device's data was removed; the notice says so above the form.
 */
export function LoginForm({
  deviceClear = null,
}: {
  deviceClear?: DeviceClearFlag | null;
} = {}) {
  const coordinator = useAccountCoordinator();
  const ceremony = usePasskeyCeremony();
  const formRef = useRef<HTMLFormElement | null>(null);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<LoginField, string>>>(
    {},
  );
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

    const errors: Partial<Record<LoginField, string>> = {};
    if (username.trim() === "") {
      errors.username = "Enter your username.";
    }
    if (password === "") {
      errors.password = "Enter your password.";
    }

    const firstInvalid: LoginField | undefined = errors.username
      ? "username"
      : errors.password
        ? "password"
        : undefined;

    if (firstInvalid) {
      setFieldErrors(errors);
      signIn.reset();
      formRef.current
        ?.querySelector<HTMLElement>(`#${LOGIN_FIELD_IDS[firstInvalid]}`)
        ?.focus();
      return;
    }

    setFieldErrors({});
    signIn.mutate({ username, password });
  }

  /**
   * One message at a time, under the door it is about: a refused password
   * under the password box, a failed passkey under the passkey button, so
   * neither reads as the other's problem.
   */
  const passwordError = signIn.isError ? formatLoginError(signIn.error) : null;
  const passkeyError = passwordError === null ? (ceremony.error ?? null) : null;

  return (
    <main className="nx-page nx-entry">
      <header className="nx-entry-head">
        <FortnightMark />
        <h1>CycleFit</h1>
        <p className="nx-entry-lead">Sign in to keep training.</p>
      </header>

      {deviceClear === null ? null : <DeviceClearNotice flag={deviceClear} />}

      <section className="nx-box">
        <form
          ref={formRef}
          noValidate
          className="nx-box-body"
          onSubmit={handleSubmit}
          data-testid="signin-form"
        >
          <div className="nx-field">
            <label className="nx-field-label" htmlFor="username">
              Username
            </label>
            <TextField
              id="username"
              type="text"
              value={username}
              onChange={(event) => {
                setUsername(event.target.value);
                setFieldErrors((prev) => clearFieldError(prev, "username"));
              }}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={32}
              aria-invalid={fieldErrors.username ? "true" : undefined}
              aria-describedby={
                fieldErrors.username ? LOGIN_ERROR_IDS.username : undefined
              }
              data-testid="username-input"
            />
            <FieldError
              id={LOGIN_ERROR_IDS.username}
              message={fieldErrors.username}
              testId="username-error"
            />
          </div>

          <div className="nx-field">
            <label className="nx-field-label" htmlFor="password">
              Password
            </label>
            <PasswordField
              id="password"
              value={password}
              onChange={(value) => {
                setPassword(value);
                setFieldErrors((prev) => clearFieldError(prev, "password"));
              }}
              autoComplete="current-password"
              testId="password-input"
              invalid={Boolean(fieldErrors.password)}
              describedBy={fieldErrors.password ? LOGIN_ERROR_IDS.password : undefined}
            />
            <FieldError
              id={LOGIN_ERROR_IDS.password}
              message={fieldErrors.password}
              testId="password-error"
            />
          </div>

          <Button
            variant="primary"
            type="submit"
            className="w-full"
            disabled={busy}
            data-testid="signin-button"
          >
            {signIn.isPending ? "Signing in…" : "Sign in"}
          </Button>
        </form>
      </section>
      {passwordError === null ? null : <AuthError message={passwordError} />}

      <p className="nx-auth-or">or</p>

      <Button
        icon="key"
        className="w-full"
        onClick={() => void handlePasskeySignIn()}
        disabled={busy}
        data-testid="passkey-signin-button"
      >
        {ceremony.pending ? "Waiting for passkey…" : "Sign in with a passkey"}
      </Button>

      {passkeyError === null ? null : <AuthError message={passkeyError} />}

      <p className="nx-auth-foot">
        Have an invite?{" "}
        <Link className="nx-link" href="/register">
          Create your account
        </Link>
        .
      </p>
    </main>
  );
}

function AuthError({ message }: { message: string }) {
  return (
    <p role="alert" data-testid="auth-error" className="nx-box-foot" data-tone="error">
      {message}
    </p>
  );
}
