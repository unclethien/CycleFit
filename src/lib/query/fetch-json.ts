import { accountFetch } from "./account-fetch";
import { HttpError } from "./client";

/**
 * Shared fetch wrapper for Route Handler calls.
 *
 * Turns a non-2xx into `HttpError` carrying the status, which is what the
 * retry policy and the Phase 3 sync engine branch on — particularly 401, which
 * means "reauthenticate", not "retry later".
 *
 * Private endpoints are called for the signed-in account (`accountFetch`): a
 * response that lands after the account changed throws `StaleAccountError`
 * rather than resolving.
 */
export async function fetchJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await accountFetch(input, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | undefined;
    try {
      const body: unknown = await response.json();
      if (typeof body === "object" && body !== null && "error" in body) {
        const error = body.error;
        if (typeof error === "object" && error !== null) {
          if ("message" in error && typeof error.message === "string") {
            message = error.message;
          }
          if ("code" in error && typeof error.code === "string") {
            code = error.code;
          }
        }
      }
    } catch {
      // Non-JSON error body (a proxy's HTML 502, say) — the status is enough.
    }
    throw new HttpError(response.status, message, code);
  }

  return (await response.json()) as T;
}
