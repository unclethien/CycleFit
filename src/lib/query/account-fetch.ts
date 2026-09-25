import {
  accountTransitionPending,
  activeAccount,
  assertAccountCurrent,
  isAccountCurrent,
  reportAccountMismatch,
  StaleAccountError,
  type AccountSnapshot,
} from "@/lib/auth/active-account";
import {
  ACCOUNT_MISMATCH_REASON,
  expectedOwnerHeaders,
} from "@/lib/auth/expected-owner";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";

import { HttpError } from "./client";

/**
 * `fetch` for a request made on behalf of the signed-in account.
 *
 * Every private endpoint is called through this — `fetchJson` and the feature
 * clients that keep their own error shapes alike — so that one rule holds for
 * all of them:
 *
 * 1. The account is captured when the request starts, and the request names it
 *    as the expected owner. The server refuses to act for anyone else.
 * 2. When the answer arrives — body included, failure included — the captured
 *    account must still be the one this document shows. If it is not, the
 *    answer is dropped and `StaleAccountError` is thrown instead, so nothing
 *    that awaited it can show A's data under B, route B somewhere A asked to
 *    go, or start a follow-up request.
 * 3. A 403 that says the server's session is someone else's asks the account
 *    coordinator to check again, and surfaces as `AccountMismatchError`.
 *
 * While an account transition is under way, a private request is refused
 * with `StaleAccountError` before anything is sent. It could name no owner,
 * and the session that answered it would be whichever one the server held
 * when it landed.
 *
 * A request carries no owner when nobody is signed in (or nothing is bound
 * yet), when it goes to a public endpoint, or when it goes anywhere but this
 * app's own API — a third party is never told who is signed in.
 *
 * Requests that carry the offline queue's owner header are left exactly as the
 * caller built them. That header is already the binding: the queue routes
 * refuse any session but the queue's owner, and the sync engine decides what a
 * late answer means for a queued operation. Turning a delivered operation into
 * a thrown error here would read as a failed send to the engine.
 */

/** Endpoints that act without, or before, a signed-in account. */
function isPublicPath(path: string): boolean {
  return (
    path === "/api/auth" ||
    path.startsWith("/api/auth/") ||
    path === "/api/health" ||
    path.startsWith("/api/health/")
  );
}

/** Whether a request to `url` acts for the signed-in account. */
export function isAccountBoundUrl(url: string): boolean {
  // Relative to this origin only: "//host/api/…" and absolute URLs are
  // somebody else's server.
  if (!url.startsWith("/api/")) return false;
  const path = url.split(/[?#]/, 1)[0] ?? url;
  return !isPublicPath(path);
}

/** A 403 that means "signed in as someone else", not "not allowed". */
export class AccountMismatchError extends HttpError {
  constructor() {
    super(403, "This tab and the server disagree about who is signed in. Checking…");
    this.name = "AccountMismatchError";
  }
}

/**
 * Work abandoned because the account changed; callers show nothing for it.
 *
 * A plain boolean rather than a type guard: `StaleAccountError` adds no members
 * to `Error`, so a guard would narrow every other `Error` to `never` in the
 * branch that shows it.
 */
export function isStaleAccountError(error: unknown): boolean {
  return error instanceof StaleAccountError;
}

/**
 * Whether work begun under `account` may still show or send anything. Work
 * begun with no account bound has nobody to go stale for.
 */
export function accountStillCurrent(account: AccountSnapshot | null): boolean {
  return account === null || isAccountCurrent(account);
}

/** Throws `StaleAccountError` for a private request made mid-transition. */
function accountFor(
  url: string,
  init: RequestInit | undefined,
): AccountSnapshot | null {
  if (!isAccountBoundUrl(url)) return null;
  if (new Headers(init?.headers).has(QUEUE_OWNER_HEADER)) return null;
  if (accountTransitionPending()) throw new StaleAccountError();
  return activeAccount();
}

/** Adds headers without changing how the caller spelled its own. */
function withHeaders(
  headers: HeadersInit | undefined,
  extra: Record<string, string>,
): HeadersInit {
  if (headers instanceof Headers || Array.isArray(headers)) {
    const merged = new Headers(headers);
    for (const [name, value] of Object.entries(extra)) merged.set(name, value);
    return merged;
  }
  return { ...headers, ...extra };
}

function namesAccountMismatch(text: string): boolean {
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== "object" || body === null || !("error" in body)) return false;
    const { error } = body;
    if (typeof error !== "object" || error === null || !("details" in error)) {
      return false;
    }
    const { details } = error;
    return (
      typeof details === "object" &&
      details !== null &&
      "reason" in details &&
      details.reason === ACCOUNT_MISMATCH_REASON
    );
  } catch {
    return false;
  }
}

/** Statuses whose responses may not carry a body at all. */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

export async function accountFetch(url: string, init?: RequestInit): Promise<Response> {
  const account = accountFor(url, init);
  if (account === null) return init === undefined ? fetch(url) : fetch(url, init);

  const bound: RequestInit = {
    ...init,
    headers: withHeaders(init?.headers, expectedOwnerHeaders(account.ownerId)),
  };

  let response: Response;
  let text: string;
  try {
    response = await fetch(url, bound);
    // Read here, so the check below also covers the time the body took: a
    // screen that parses what it is handed must never parse it for B.
    text = await response.text();
  } catch (error) {
    // A lost connection or an abort after the account changed is not this
    // account's failure to report either.
    assertAccountCurrent(account);
    throw error;
  }
  assertAccountCurrent(account);

  if (response.status === 403 && namesAccountMismatch(text)) {
    reportAccountMismatch();
    throw new AccountMismatchError();
  }

  return new Response(NULL_BODY_STATUSES.has(response.status) ? null : text, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
