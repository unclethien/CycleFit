"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";

import { Button, FieldError, TextField } from "@/components/nx";
import { FortnightMark } from "@/components/nx/fortnight-mark";
import { displayNameSchema } from "@/lib/auth/display-name";
import { passwordMatchesUsername, passwordSchema } from "@/lib/auth/password";
import { usernameSchema } from "@/lib/auth/username";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";

import { useAccountCoordinator } from "./account-provider";
import { signInThenReplace } from "./account-transition";
import { formatRegisterError } from "./auth-errors";
import { PasswordField } from "./password-field";

type FieldName = "username" | "displayName" | "password";

const FIELD_ORDER: readonly FieldName[] = ["username", "displayName", "password"];

const FIELD_IDS: Record<FieldName, string> = {
  username: "username",
  displayName: "display-name",
  password: "password",
};

const ERROR_IDS: Record<FieldName, string> = {
  username: "username-error",
  displayName: "display-name-error",
  password: "password-error",
};

/** The server's answer when the name is already registered. */
function isTakenUsername(error: unknown): boolean {
  return error instanceof HttpError && error.status === 409;
}

function clearFieldError(
  errors: Partial<Record<FieldName, string>>,
  field: FieldName,
): Partial<Record<FieldName, string>> {
  if (!(field in errors)) return errors;
  const next = { ...errors };
  delete next[field];
  return next;
}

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
 * account. Validation issues are reported at each failing field at once, with
 * `aria-invalid` and `aria-describedby` pointing at that field's message, and
 * focus moves to the first failing field. Form-level server refusals stay below
 * the button.
 */
export function RegisterForm() {
  const coordinator = useAccountCoordinator();
  const searchParams = useSearchParams();
  const formRef = useRef<HTMLFormElement | null>(null);

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [inviteToken, setInviteToken] = useState(searchParams.get("invite") ?? "");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, string>>>(
    {},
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
    const errors: Partial<Record<FieldName, string>> = {};

    const parsedUsername = usernameSchema.safeParse(username);
    if (username.trim() === "") {
      errors.username = "Enter a username.";
    } else if (!parsedUsername.success) {
      errors.username = parsedUsername.error.issues[0]?.message ?? "Enter a username.";
    }

    const parsedName = displayNameSchema.safeParse(displayName);
    if (!parsedName.success) {
      errors.displayName = parsedName.error.issues[0]?.message ?? "Enter a name.";
    }

    const parsedPassword = passwordSchema.safeParse(password);
    if (password === "") {
      errors.password = "Enter a password.";
    } else if (!parsedPassword.success) {
      errors.password = parsedPassword.error.issues[0]?.message ?? "Enter a password.";
    } else if (
      username.trim() !== "" &&
      passwordMatchesUsername(parsedPassword.data, username)
    ) {
      errors.password = "Choose something other than your username.";
    }

    const firstInvalid = FIELD_ORDER.find((field) => errors[field] !== undefined);
    if (firstInvalid) {
      setFieldErrors(errors);
      register.reset();
      formRef.current
        ?.querySelector<HTMLElement>(`#${FIELD_IDS[firstInvalid]}`)
        ?.focus();
      return;
    }

    if (!parsedUsername.success || !parsedName.success || !parsedPassword.success) {
      return;
    }

    setFieldErrors({});
    register.mutate(
      {
        username: parsedUsername.data,
        displayName: parsedName.data,
        password: parsedPassword.data,
        // A blank code is left out rather than sent empty, so the server decides
        // whether one was needed.
        ...(needsInvite && inviteToken.trim() !== ""
          ? { inviteToken: inviteToken.trim() }
          : {}),
      },
      {
        onError: (error) => {
          if (isTakenUsername(error)) {
            formRef.current
              ?.querySelector<HTMLElement>(`#${FIELD_IDS.username}`)
              ?.focus();
          }
        },
      },
    );
  }

  /**
   * A taken name is the one server refusal that belongs to a field, so it is
   * said under the username; every other refusal stays below the button.
   */
  const takenUsername =
    register.isError && isTakenUsername(register.error)
      ? formatRegisterError(register.error)
      : undefined;
  const serverError =
    register.isError && takenUsername === undefined
      ? formatRegisterError(register.error)
      : null;
  const shownErrors: Partial<Record<FieldName, string>> = {
    ...fieldErrors,
    ...(fieldErrors.username === undefined && takenUsername !== undefined
      ? { username: takenUsername }
      : {}),
  };

  /**
   * Each failing field points at its own inline error message.
   */
  function describe(field: FieldName): {
    "aria-invalid"?: "true";
    "aria-describedby"?: string;
  } {
    if (!shownErrors[field]) return {};
    return { "aria-invalid": "true", "aria-describedby": ERROR_IDS[field] };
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
          ref={formRef}
          noValidate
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
              onChange={(event) => {
                setUsername(event.target.value);
                setFieldErrors((prev) => clearFieldError(prev, "username"));
                if (takenUsername !== undefined) register.reset();
              }}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={32}
              data-testid="username-input"
              {...describe("username")}
            />
            <FieldError
              id={ERROR_IDS.username}
              message={shownErrors.username}
              testId="username-error"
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
              onChange={(event) => {
                setDisplayName(event.target.value);
                setFieldErrors((prev) => clearFieldError(prev, "displayName"));
              }}
              autoComplete="name"
              maxLength={80}
              data-testid="display-name-input"
              {...describe("displayName")}
            />
            <FieldError
              id={ERROR_IDS.displayName}
              message={shownErrors.displayName}
              testId="display-name-error"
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
              autoComplete="new-password"
              testId="password-input"
              invalid={Boolean(shownErrors.password)}
              describedBy={shownErrors.password ? ERROR_IDS.password : undefined}
            />
            <FieldError
              id={ERROR_IDS.password}
              message={shownErrors.password}
              testId="password-error"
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
                  Registration is invite-only on this instance. Enter the code you were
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

          {serverError ? (
            <p role="alert" data-testid="auth-error" className="nx-field-error">
              {serverError}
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
