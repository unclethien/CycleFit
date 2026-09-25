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

/**
 * Turns an authenticator failure into something a user can act on.
 *
 * `NotAllowedError` is the one worth special-casing: it covers both "the user
 * cancelled" and "the RP ID does not match this origin", and without a hint
 * the second looks like the first while actually being a deploy
 * misconfiguration (TRUENAS_DEPLOYMENT.md troubleshooting).
 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "NotAllowedError") {
      return "Passkey prompt was dismissed or timed out. If this keeps happening, check that the site's domain matches PASSKEY_RP_ID.";
    }
    if (error.name === "InvalidStateError") {
      return "This device already has a passkey for this account.";
    }
    return error.message;
  }
  return "Something went wrong.";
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
    async (params: { credentialLabel?: string } = {}): Promise<boolean> => {
      setState({ pending: true, error: null });
      try {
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

        setState({ pending: false, error: null });
        return true;
      } catch (error) {
        // The document is being replaced for the new account; there is
        // nothing to tell the old one.
        const stale = error instanceof StaleAccountError;
        setState({ pending: false, error: stale ? null : describeError(error) });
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
      setState({ pending: false, error: describeError(error) });
      return false;
    }
  }, []);

  return { ...state, register, authenticate };
}
