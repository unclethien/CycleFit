/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Login.jsx, the RegisterSheet: name field, invite code
 * field shown only when the instance is invite-only, and the create button),
 * licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: a route instead of a
 * sheet so the invite link can land on it, the first user of an instance
 * registers freely as its administrator, and the account is created with a
 * username and password — a passkey is added later from Settings.
 */
"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { Button, TextField } from "@/components/controls";
import { Icon } from "@/components/icon";
import { displayNameSchema } from "@/lib/auth/display-name";
import { passwordMatchesUsername, passwordSchema } from "@/lib/auth/password";
import { usernameSchema } from "@/lib/auth/username";
import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";

import { useAccountCoordinator } from "./account-provider";
import { signInThenReplace } from "./account-transition";
import { PasswordField } from "./password-field";

type FieldName = "username" | "displayName" | "password";

/** The one message line, referenced by whichever field it is about. */
const AUTH_ERROR_ID = "register-error";

/**
 * Account creation.
 *
 * Two modes (validation decision 2026-08-24): the very first user of an
 * instance registers freely; everyone after needs an invite token, which
 * normally arrives in the URL from an admin-generated link.
 *
 * Validated here with the same three schemas the Route Handler re-validates
 * with, so a refusal that the server would issue anyway — an eleven-character
 * password, a username with a space — costs no round trip and no rate-limit
 * budget.
 *
 * The fields sit in a real `<form>`, so Enter from any of them creates the
 * account. One message is shown at a time, below the button, and the field it
 * belongs to is marked `aria-invalid` and pointed at it by `aria-describedby`
 * — a screen reader reaching a rejected field hears why without hunting for a
 * line at the bottom of the page.
 */
export function RegisterForm() {
  const coordinator = useAccountCoordinator();
  const searchParams = useSearchParams();

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [inviteToken, setInviteToken] = useState(searchParams.get("invite") ?? "");
  const [invalid, setInvalid] = useState<{ field: FieldName; message: string } | null>(
    null,
  );

  const mode = useQuery({
    queryKey: authKeys.registrationMode(),
    queryFn: () => fetchJson<{ bootstrap: boolean }>("/api/auth/registration-mode"),
  });

  const needsInvite = mode.data ? !mode.data.bootstrap : false;

  const register = useMutation({
    mutationFn: (input: {
      username: string;
      displayName: string;
      password: string;
      inviteToken?: string;
    }) =>
      // The walkthrough runs once, here, while it is still obvious why the app
      // is asking to be installed. Creating the account signs it in, so this is
      // an account transition ending in a fresh document, like sign-in.
      signInThenReplace(coordinator, "/install", async () => {
        await fetchJson<{ ok: true; isFirstUser: boolean }>(
          "/api/auth/password/register",
          { method: "POST", body: JSON.stringify(input) },
        );
        return true;
      }),
  });

  /**
   * Guarded rather than left to the disabled button: Enter submits a form
   * whose submit button is disabled, so without this a slow `POST` could be
   * sent twice.
   */
  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (register.isPending || mode.isPending) return;
    submit();
  }

  function submit(): void {
    const parsedUsername = usernameSchema.safeParse(username);
    if (!parsedUsername.success) {
      setInvalid({
        field: "username",
        message: parsedUsername.error.issues[0]?.message ?? "Enter a username.",
      });
      return;
    }

    const parsedName = displayNameSchema.safeParse(displayName);
    if (!parsedName.success) {
      setInvalid({
        field: "displayName",
        message: parsedName.error.issues[0]?.message ?? "Enter a name.",
      });
      return;
    }

    const parsedPassword = passwordSchema.safeParse(password);
    if (!parsedPassword.success) {
      setInvalid({
        field: "password",
        message: parsedPassword.error.issues[0]?.message ?? "Enter a password.",
      });
      return;
    }

    if (passwordMatchesUsername(parsedPassword.data, parsedUsername.data)) {
      setInvalid({
        field: "password",
        message: "Choose something other than your username.",
      });
      return;
    }

    setInvalid(null);
    register.mutate({
      username: parsedUsername.data,
      displayName: parsedName.data,
      password: parsedPassword.data,
      ...(needsInvite ? { inviteToken: inviteToken.trim() } : {}),
    });
  }

  const error = invalid?.message ?? (register.isError ? register.error.message : null);

  /**
   * Only the field the message is about gets pointed at it. A server refusal
   * ("that username is taken") arrives without a field, and describing every
   * input with it would be worse than describing none.
   */
  function describe(field: FieldName): {
    "aria-invalid"?: "true";
    "aria-describedby"?: string;
  } {
    if (invalid?.field !== field) return {};
    return { "aria-invalid": "true", "aria-describedby": AUTH_ERROR_ID };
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
          : "Pick a username and password. You can add a passkey later in Settings."}
      </p>

      <form onSubmit={handleSubmit} data-testid="register-form">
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
            {...describe("username")}
          />
          <span className="dim small">
            Lowercase letters, numbers, dots, dashes and underscores. You can&rsquo;t
            change it later.
          </span>
        </div>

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
            {...describe("displayName")}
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
            autoComplete="new-password"
            testId="password-input"
            invalid={invalid?.field === "password"}
            describedBy={invalid?.field === "password" ? AUTH_ERROR_ID : undefined}
          />
          <span className="dim small">At least 12 characters.</span>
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
          type="submit"
          disabled={register.isPending || mode.isPending}
          data-testid="register-button"
        >
          {register.isPending ? "Creating account…" : "Create account"}
        </Button>

        {error ? (
          <p
            id={AUTH_ERROR_ID}
            role="alert"
            data-testid="auth-error"
            className="small err field-err"
          >
            {error}
          </p>
        ) : null}
      </form>

      <p className="dim small foot">
        Already set up? <Link href="/login">Sign in</Link>.
      </p>
    </main>
  );
}
