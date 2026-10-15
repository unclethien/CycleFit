"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { Button, TextField } from "@/components/nx";
import { FortnightMark } from "@/components/nx/fortnight-mark";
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

  /**
   * Only a confirmed first-user instance goes without the invite field. A
   * failed read shows it: hiding it would leave an invitee submitting into
   * "Registration requires an invite." with nowhere to put the code, while a
   * first user can leave it blank and still register.
   */
  const needsInvite = mode.data ? !mode.data.bootstrap : mode.isError;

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
      // A blank code is left out rather than sent empty, so the server decides
      // whether one was needed.
      ...(needsInvite && inviteToken.trim() !== ""
        ? { inviteToken: inviteToken.trim() }
        : {}),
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
    <main className="nx-page nx-entry">
      <header className="nx-entry-head">
        <FortnightMark />
        <h1>{mode.data?.bootstrap ? "Set up CycleFit" : "Create your account"}</h1>
        <p className="nx-entry-lead">
          {mode.data?.bootstrap
            ? "You're the first user, so this account administers the instance."
            : "Pick a username and password. You can add a passkey later in Settings."}
        </p>
      </header>

      <section className="nx-box">
        <form
          className="nx-box-body"
          onSubmit={handleSubmit}
          data-testid="register-form"
        >
          <div className="nx-field">
            <label className="nx-field-label" htmlFor="username">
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
            <span className="nx-form-note">
              Lowercase letters, numbers, dots, dashes and underscores. You can&rsquo;t
              change it later.
            </span>
          </div>

          <div className="nx-field">
            <label className="nx-field-label" htmlFor="display-name">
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

          <div className="nx-field">
            <label className="nx-field-label" htmlFor="password">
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
            <span className="nx-form-note">At least 12 characters.</span>
          </div>

          {needsInvite ? (
            <div className="nx-field">
              <label className="nx-field-label" htmlFor="invite-code">
                Invite code
              </label>
              <TextField
                id="invite-code"
                type="text"
                className="nx-input-code"
                value={inviteToken}
                onChange={(event) => setInviteToken(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                aria-describedby="invite-code-note"
                data-testid="invite-input"
              />
              {mode.data ? (
                <span className="nx-form-note" id="invite-code-note">
                  Registration is invite-only on this instance — enter the code you were
                  given.
                </span>
              ) : (
                <>
                  <span
                    className="nx-form-note"
                    id="invite-code-note"
                    data-testid="registration-mode-error"
                  >
                    Couldn&rsquo;t check whether you need an invite. If you were sent a
                    code, enter it here.
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="reset"
                    className="justify-self-start"
                    disabled={mode.isFetching}
                    onClick={() => void mode.refetch()}
                    data-testid="registration-mode-retry"
                  >
                    Try again
                  </Button>
                </>
              )}
            </div>
          ) : null}

          <Button
            variant="primary"
            type="submit"
            className="w-full"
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
              className="nx-field-error"
            >
              {error}
            </p>
          ) : null}
        </form>
      </section>

      <p className="nx-auth-foot">
        Already set up?{" "}
        <Link className="nx-link" href="/login">
          Sign in
        </Link>
        .
      </p>
    </main>
  );
}
