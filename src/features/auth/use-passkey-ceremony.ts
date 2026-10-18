"use client";

import { useCallback, useState } from "react";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

import {
  accountTransitionPending,
  activeAccount,
  assertAccountCurrent,
  StaleAccountError,
} from "@/lib/auth/active-account";
import { HttpError } from "@/lib/query/client";
import { describePasskeyError } from "./passkey-errors";
import { fetchJson } from "@/lib/query/fetch-json";

/**
 * Drives both WebAuthn ceremonies from the browser.
 *
 * Both are the same two round-trips — fetch options, hand them to the
 * authenticator, post the response — so they share one hook rather than two
 * near-identical copies.
 */

export type CeremonyState = {
  pending: boolean;
  error: string | null;
};

/** Whether the server asked for a fresh confirmation before adding a credential. */
function needsReauthentication(error: unknown): boolean {
  return error instanceof HttpError && error.code === "reauth_required";
}

export function usePasskeyCeremony() {
  const [state, setState] = useState<CeremonyState>({ pending: false, error: null });

  /**
   * Adds a passkey to the signed-in account.
   *
   * Takes no identity: accounts are created with a username and password, so
   * both routes read the account from the session and answer 401 without one.
   *
   * Which session that is, is whoever is signed in when the request lands, and
   * the WebAuthn routes carry no expected owner. The authenticator prompt can
   * sit open for a minute, long enough for another tab to sign someone else
   * in, and a passkey created for this account must not be attached to theirs.
   * So the ceremony is bound to the account it started for: it does not start
   * during an account transition, and it stops before the verify request if the
   * document's account has changed since the options were asked for.
   */
  const register = useCallback(
    async (
      params: {
        credentialLabel?: string;
        /**
         * Asked when the server wants a fresh confirmation first. Resolves true
         * once the person confirmed, and the ceremony then runs again once;
         * false leaves it abandoned without an error to show.
         */
        confirmIdentity?: () => Promise<boolean>;
      } = {},
    ): Promise<boolean> => {
      setState({ pending: true, error: null });

      async function attempt(): Promise<void> {
        if (accountTransitionPending()) throw new StaleAccountError();
        const account = activeAccount();

        const options = await fetchJson<PublicKeyCredentialCreationOptionsJSON>(
          "/api/auth/webauthn/options",
          {
            method: "POST",
            body: JSON.stringify({ kind: "registration" }),
          },
        );

        const attestation = await startRegistration({ optionsJSON: options });

        assertAccountCurrent(account);
        await fetchJson<{ ok: true }>("/api/auth/webauthn/verify", {
          method: "POST",
          body: JSON.stringify({
            kind: "registration",
            ...(params.credentialLabel
              ? { credentialLabel: params.credentialLabel }
              : {}),
            response: attestation,
          }),
        });
      }

      try {
        try {
          await attempt();
        } catch (error) {
          if (!needsReauthentication(error) || params.confirmIdentity === undefined) {
            throw error;
          }
          if (!(await params.confirmIdentity())) {
            setState({ pending: false, error: null });
            return false;
          }
          await attempt();
        }

        setState({ pending: false, error: null });
        return true;
      } catch (error) {
        // The document is being replaced for the new account; there is
        // nothing to tell the old one.
        const stale = error instanceof StaleAccountError;
        setState({ pending: false, error: stale ? null : describePasskeyError(error) });
        return false;
      }
    },
    [],
  );

  const authenticate = useCallback(async (): Promise<boolean> => {
    setState({ pending: true, error: null });
    try {
      const options = await fetchJson<PublicKeyCredentialRequestOptionsJSON>(
        "/api/auth/webauthn/options",
        {
          method: "POST",
          body: JSON.stringify({ kind: "authentication" }),
        },
      );

      const assertion = await startAuthentication({ optionsJSON: options });

      await fetchJson<{ ok: true }>("/api/auth/webauthn/verify", {
        method: "POST",
        body: JSON.stringify({ kind: "authentication", response: assertion }),
      });

      setState({ pending: false, error: null });
      return true;
    } catch (error) {
      setState({ pending: false, error: describePasskeyError(error) });
      return false;
    }
  }, []);

  return { ...state, register, authenticate };
}
