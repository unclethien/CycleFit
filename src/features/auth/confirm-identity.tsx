"use client";

import { startAuthentication } from "@simplewebauthn/browser";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { useEffect, useState } from "react";

import { Button, FieldError } from "@/components/nx";
import { PasswordField } from "@/features/auth/password-field";
import { describePasskeyError } from "@/features/auth/passkey-errors";
import { openSheet } from "@/features/ui/sheet-store";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { fetchJson } from "@/lib/query/fetch-json";

/**
 * "Confirm it's you" — the step before adding a way to sign in.
 *
 * The server asks for it (`reauth_required`) when the session has been quiet
 * for a while, because a session alone cannot say who is holding the phone. A
 * password is checked against the signed-in account; a passkey assertion must
 * come from one of its credentials. Neither creates a session: the only effect
 * is the server remembering, for a few minutes, that this session just proved
 * itself.
 */

async function confirmWithPassword(password: string): Promise<void> {
  await fetchJson<{ ok: true }>("/api/auth/reauthenticate", {
    method: "POST",
    body: JSON.stringify({ kind: "password", password }),
  });
}

async function confirmWithPasskey(): Promise<void> {
  const options = await fetchJson<PublicKeyCredentialRequestOptionsJSON>(
    "/api/auth/webauthn/options",
    { method: "POST", body: JSON.stringify({ kind: "authentication" }) },
  );

  const assertion = await startAuthentication({ optionsJSON: options });

  await fetchJson<{ ok: true }>("/api/auth/reauthenticate", {
    method: "POST",
    body: JSON.stringify({ kind: "passkey", response: assertion }),
  });
}

type Settle = (confirmed: boolean) => void;

/** The deferred "this sheet was dismissed" check, armed on unmount. */
type Dismissal = { arm: () => void; disarm: () => void };

function ConfirmIdentitySheet({
  hasPassword,
  settle,
  dismissal,
}: {
  hasPassword: boolean;
  settle: Settle;
  dismissal: Dismissal;
}) {
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The sheet can be swiped or tapped away without any of its own buttons, and
  // the caller is waiting. A remount in the same tick (React's development
  // double-run) must not read as a dismissal, hence the deferred check that the
  // next mount cancels.
  useEffect(() => {
    dismissal.disarm();

    return () => {
      dismissal.arm();
    };
  }, [dismissal]);

  async function run(action: () => Promise<void>): Promise<void> {
    if (pending) return;
    setPending(true);
    setError(null);

    try {
      await action();
      settle(true);
    } catch (failure) {
      setPending(false);
      // The document is changing accounts; nothing here is for this one.
      if (isStaleAccountError(failure)) return;
      setError(describePasskeyError(failure));
    }
  }

  return (
    <div className="grid gap-4">
      <div>
        <h3>Confirm it&rsquo;s you</h3>
        <p className="nx-sheet-sub">
          Adding a way to sign in needs a fresh check, because a signed-in phone does
          not prove who is holding it.
        </p>
      </div>

      {hasPassword ? (
        <div className="nx-field">
          <label className="nx-field-label" htmlFor="confirm-password-input">
            Password
          </label>
          <PasswordField
            id="confirm-password-input"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            testId="confirm-password-input"
            invalid={error !== null}
          />
        </div>
      ) : null}

      <FieldError message={error ?? undefined} testId="confirm-identity-error" />

      <div className="grid gap-2">
        {hasPassword ? (
          <Button
            variant="primary"
            className="w-full"
            disabled={pending || password === ""}
            onClick={() => void run(() => confirmWithPassword(password))}
            data-testid="confirm-with-password"
          >
            {pending ? "Checking…" : "Confirm"}
          </Button>
        ) : null}
        <Button
          variant={hasPassword ? "ghost" : "primary"}
          className="w-full"
          disabled={pending}
          onClick={() => void run(confirmWithPasskey)}
          data-testid="confirm-with-passkey"
        >
          Use a passkey
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          onClick={() => settle(false)}
          data-testid="cancel-confirm-identity"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * Opens the confirmation and resolves once it is decided: true after a
 * successful check, false when it is cancelled or dismissed.
 */
export function confirmIdentity(options: { hasPassword: boolean }): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let handle: ReturnType<typeof openSheet> | null = null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const dismissal: Dismissal = {
      arm: () => {
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => settle(false), 0);
      },
      disarm: () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
      },
    };

    const settle: Settle = (confirmed) => {
      if (settled) return;
      settled = true;
      dismissal.disarm();
      handle?.close();
      resolve(confirmed);
    };

    handle = openSheet(
      () => (
        <ConfirmIdentitySheet
          hasPassword={options.hasPassword}
          settle={settle}
          dismissal={dismissal}
        />
      ),
      { locked: false },
    );
  });
}
