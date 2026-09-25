import { z } from "zod";

import type { SessionUser } from "@/server/auth/session";

/**
 * Who the app is showing data for, and since when.
 *
 * One coordinator per document decides this; every screen, query client and
 * account-bound request is meant to follow it rather than ask on its own. Before
 * it existed, Today, the logger, the coach dock, the sync provider and the
 * reauthentication prompt each combined the session query and the companion
 * cookie in their own way, and each combination had its own window in which
 * one account's data sat under another account's session.
 *
 * - `ownerId` is the account whose data may be shown. `null` means nobody's:
 *   signed out, or between two owners.
 * - `epoch` counts authentication transitions. It only goes up, and it moves
 *   whenever the owner changes or a transition begins, so (owner, epoch) names
 *   one uninterrupted stretch of one account being shown. Query clients are
 *   keyed by it (src/lib/query/client.ts).
 * - `status`:
 *   - `checking` — the server has not answered for this epoch yet. With an
 *     owner, that owner came from the companion cookie at cold start.
 *   - `verified` — the server confirmed `ownerId` in this epoch.
 *   - `offline` — the owner is known only on this device: the server could not
 *     be reached, or no longer holds a session while the companion cookie still
 *     names a local queue. It identifies which IndexedDB queue to open and
 *     authorizes nothing (src/lib/auth/user-cookie.ts); the server still
 *     decides every request by the session cookie.
 *   - `anonymous` — the device names no queue, and the server says nobody is
 *     signed in or could not be asked. Either way there is nobody to show.
 *
 * The rules that make this safe:
 *
 * 1. A verification captures a ticket (epoch, sequence and the cookie) when it
 *    begins. Its answer is applied only if no transition and no newer
 *    verification started since; anything else is discarded, so a slow answer
 *    about the old session cannot overwrite a newer one. If the cookie changed
 *    while it was asked, the answer may predate a sign-in or sign-out, so it is
 *    asked again under the cookie as it is now — unless the answer itself names
 *    the account the cookie now names, as it does when the session endpoint
 *    repairs the cookie in the same response.
 * 2. A document that may hold an owner's data never renders another. That is
 *    the owner the companion cookie named when the document opened — its
 *    server-rendered props were built for that session — or else the first
 *    owner an answer applied, confirmed by the server or opened from its local
 *    queue. From the moment that owner starts to leave, private views are
 *    blocked; once the next owner is settled the document is replaced.
 *    Server-rendered payloads, Next's client router cache and module-level
 *    stores were all built for the departing owner, and a fresh document is
 *    the one fence that covers every one of them. This includes a document
 *    whose very first answer names someone other than its cookie: the account
 *    changed after the page was requested. A cookie the browser will not
 *    update would make every fresh document see that same pair, so each tab
 *    reloads for a given pair only once in a short while
 *    (src/lib/auth/mismatch-reload-guard.ts); the repeat was requested after
 *    the server had already answered, so it was rendered for that answer and
 *    settles on it. A document that opened with no cookie showed nobody, so
 *    its first owner arms the fence rather than trips it.
 * 3. The companion cookie is read as a hint. A recheck or an in-app navigation
 *    that finds it naming someone other than the current owner acts at once
 *    rather than waiting for the server, which is what keeps a
 *    back-forward-cache restore or a soft sign-in from showing screens under
 *    the wrong account while the answer is in flight. When the owner it no
 *    longer names is the one this document showed, the document is replaced
 *    right there and the fresh one asks the server: waiting for the answer
 *    first would reload the next screen after someone had started typing into
 *    it. Otherwise it blocks and asks. A cookie value the server has already
 *    contradicted — a verified answer named someone else while the cookie
 *    read this — carries no news, so it is not acted on until it changes;
 *    rechecks still ask the server, whose answer decides. Without that, a
 *    cookie the browser refuses to update would reload the tab at every
 *    navigation and focus.
 * 4. Other tabs are told when a transition begins, and when a verification
 *    settles on an owner other than the one this document last settled on —
 *    never by a document's first answer, and never by a replacement, which
 *    each fresh document settles for itself. So two tabs cannot set each
 *    other reloading or rechecking.
 */

export type AccountStatus = "checking" | "verified" | "offline" | "anonymous";

export type AccountState = Readonly<{
  ownerId: string | null;
  epoch: number;
  status: AccountStatus;
}>;

/** What the session endpoint answered, when it answered at all. */
export type SessionPayload = Readonly<{ user: SessionUser | null }>;

export type SessionOutcome =
  { kind: "session"; user: SessionUser | null } | { kind: "unreachable" };

export type VerificationTicket = Readonly<{
  epoch: number;
  sequence: number;
  /** The companion cookie's owner when the question was asked. */
  hint: string | null;
}>;

export type VerificationResult = Readonly<{ accepted: boolean; state: AccountState }>;

export type AccountCoordinatorDeps = {
  /** Asks the server who is signed in. Resolves `unreachable` rather than throwing. */
  fetchSession(signal: AbortSignal): Promise<SessionOutcome>;
  /** The companion cookie's owner, or null. */
  readOwnerHint(): string | null;
  /** Tells other tabs to recheck. Carries no account data. */
  announce(): void;
  /** Replaces the document. */
  reload(destination: string): void;
  /** Where a reload goes when the transition named no destination. */
  currentLocation(): string;
  /**
   * Asked before a document whose first answer contradicted its cookie is
   * replaced: true to reload, false when the same cookie and answer already
   * reloaded this tab moments ago. Without it, every such document reloads.
   */
  claimMismatchReload?(hint: string, answered: string | null): boolean;
  /**
   * Runs synchronously inside every commit, before subscribers hear of it — the
   * query scopes follow the owner here so no render can see a new owner with
   * the old client. `accepted` is the server's answer when this commit applied
   * one.
   */
  onCommit?(state: AccountState, accepted: SessionPayload | null): void;
};

export type AccountCoordinator = {
  getState(): AccountState;
  /** The last server answer applied, for seeding session observers. */
  getAcceptedSession(): SessionPayload | null;
  /** True while private views and writes must not run. */
  isBlocked(): boolean;
  /** Whether work started for (owner, epoch) may still show or write anything. */
  isCurrent(ownerId: string, epoch: number): boolean;
  subscribe(listener: () => void): () => void;
  /**
   * Starts an account transition — before sending credentials, or signing out.
   * Moves to a new epoch with no owner, discards verifications in flight and
   * tells other tabs. `destination` is where the document goes if the
   * transition leaves a confirmed owner; it must be a same-origin path.
   */
  begin(options?: { destination?: string }): AccountState;
  /** Issues the ticket a verification's answer will be checked against. */
  ticket(): VerificationTicket;
  /**
   * Applies an answer if its ticket is still current. Returns whether it was.
   * An answer the cookie has moved on from is not applied; the coordinator
   * asks again itself.
   */
  complete(ticket: VerificationTicket, outcome: SessionOutcome): boolean;
  /** Asks the server now, outside every query cache, and applies the answer. */
  verify(): Promise<VerificationResult>;
  /**
   * The same, for focus, visibility, page restore and cross-tab triggers. If
   * the cookie hint already names someone else it acts at once, as
   * `followOwnerHint` does; otherwise it asks, joining a verification already
   * asked under the same cookie rather than starting another.
   */
  recheck(): Promise<VerificationResult>;
  /**
   * For in-app navigation: compares the cookie hint with the current owner
   * locally, and only when they differ acts at once — replacing the document
   * with `destination`, the route being navigated to, if the owner it showed
   * has left, otherwise blocking and asking the server. Returns the
   * verification that will settle it, or null when nothing needs asking. A
   * soft sign-in, registration or sign-out moves scope here, at the navigation
   * that follows it, before the next screen can hold any state.
   */
  followOwnerHint(destination?: string): Promise<VerificationResult> | null;
  /**
   * Whether the cookie hint names someone other than the owner, leaving aside
   * a value the server has already contradicted. A read, safe during render:
   * when true, `followOwnerHint` will act.
   */
  hintDiffers(): boolean;
  /**
   * Finishes a transition with a full-document navigation to a same-origin
   * path, so nothing the old document rendered or cached survives it. Blocks
   * private views until the document goes. Does nothing when a replacement is
   * already under way — a departure may have started one.
   */
  replaceDocument(destination: string): void;
  /** Abandons any verification in flight; its answer will be discarded. */
  stop(): void;
};

/** Longer than a healthy round trip, short enough that lie-fi cannot strand a transition. */
export const VERIFY_TIMEOUT_MS = 10_000;

/** What a server render, and hydration, see: nobody yet. */
export const SERVER_ACCOUNT_STATE: AccountState = Object.freeze({
  ownerId: null,
  epoch: 0,
  status: "checking",
});

export const SESSION_ENDPOINT = "/api/auth/session";

const UNREACHABLE: SessionOutcome = { kind: "unreachable" };

const sessionUserSchema: z.ZodType<SessionUser> = z.object({
  id: z.string().min(1),
  username: z.string(),
  displayName: z.string(),
  isAdmin: z.boolean(),
});

const sessionPayloadSchema = z.object({ user: sessionUserSchema.nullable() });

/**
 * The session endpoint's body, validated. Anything that is not its shape — a
 * proxy's HTML error page, a truncated body — is treated as no answer rather
 * than as "signed out", because signing someone out on a garbled response
 * would hide the local workout they opened the app for.
 */
export function parseSessionPayload(body: unknown): SessionOutcome {
  const parsed = sessionPayloadSchema.safeParse(body);
  return parsed.success ? { kind: "session", user: parsed.data.user } : UNREACHABLE;
}

/** The browser's request for the answer. `no-store`, so no HTTP cache answers instead. */
export async function requestSession(signal: AbortSignal): Promise<SessionOutcome> {
  let response: Response;
  try {
    response = await fetch(SESSION_ENDPOINT, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
      signal,
    });
  } catch {
    return UNREACHABLE;
  }

  if (!response.ok) return UNREACHABLE;

  try {
    return parseSessionPayload(await response.json());
  } catch {
    return UNREACHABLE;
  }
}

/** Same-origin absolute paths only; a transition must not become an open redirect. */
function assertSameOriginPath(destination: string): void {
  if (
    !destination.startsWith("/") ||
    destination.startsWith("//") ||
    destination.startsWith("/\\")
  ) {
    throw new Error(
      `Account transitions may only go to a same-origin path: ${destination}`,
    );
  }
}

export function createAccountCoordinator(
  deps: AccountCoordinatorDeps,
): AccountCoordinator {
  const listeners = new Set<() => void>();

  const openingHint = deps.readOwnerHint();
  let state: AccountState = Object.freeze({
    ownerId: openingHint,
    epoch: 0,
    status: "checking",
  });
  let accepted: SessionPayload | null = null;

  /**
   * The owner whose data this document may hold: the cookie's owner when it
   * opened, whose session the server rendered it for, or else the first owner
   * an answer applied.
   */
  let confirmedOwner: string | null = openingHint;
  /**
   * The cookie value a verified answer contradicted, while the cookie still
   * reads it; undefined when the last verified answer agreed with the cookie.
   */
  let contradictedHint: string | null | undefined;
  /**
   * The owner the last applied answer settled on; other tabs hear of changes
   * to it. Undefined until this document's first answer.
   */
  let settledOwner: string | null | undefined;
  let destination: string | null = null;
  let reloading = false;
  /** The cookie names someone the server has not been asked about yet. */
  let hintPending = false;

  let sequence = 0;
  let latestSequence = 0;
  /**
   * The verification this coordinator is waiting on. Its ticket and controller
   * move on when a drifted answer is asked again; the promise stays the one
   * every joined caller holds.
   */
  let flight: {
    ticket: VerificationTicket;
    controller: AbortController;
    promise: Promise<VerificationResult>;
  } | null = null;

  const departed = () => confirmedOwner !== null && state.ownerId !== confirmedOwner;
  const isBlocked = () => reloading || hintPending || departed();

  function hintDiffers(hint: string | null): boolean {
    return hint !== state.ownerId && hint !== contradictedHint;
  }

  function isTicketCurrent(ticket: VerificationTicket): boolean {
    return ticket.epoch === state.epoch && ticket.sequence === latestSequence;
  }

  function abandonInFlight(): void {
    flight?.controller.abort();
    flight = null;
  }

  function notify(): void {
    for (const listener of [...listeners]) listener();
  }

  function commit(
    next: AccountState,
    answer: SessionPayload | null,
    announce: boolean,
  ): void {
    state = Object.freeze({ ...next });
    if (answer !== null) accepted = answer;

    deps.onCommit?.(state, answer);
    if (announce) deps.announce();

    if (!departed()) destination = null;
    const mustReload = departed() && state.status !== "checking" && !reloading;
    if (mustReload) reloading = true;

    notify();

    if (mustReload) deps.reload(destination ?? deps.currentLocation());
  }

  function beginTransition(
    options: { destination?: string },
    announce: boolean,
  ): AccountState {
    if (options.destination !== undefined) assertSameOriginPath(options.destination);

    abandonInFlight();
    destination = options.destination ?? destination;
    accepted = null;
    commit(
      { ownerId: null, epoch: state.epoch + 1, status: "checking" },
      null,
      announce,
    );
    return state;
  }

  /** A new sequence under the cookie as it is now; older tickets go stale. */
  function issue(): VerificationTicket {
    sequence += 1;
    latestSequence = sequence;
    return Object.freeze({
      epoch: state.epoch,
      sequence,
      hint: deps.readOwnerHint(),
    });
  }

  function ticket(): VerificationTicket {
    abandonInFlight();
    return issue();
  }

  type Applied = "applied" | "stale" | "drifted";

  function apply(issued: VerificationTicket, outcome: SessionOutcome): Applied {
    if (!isTicketCurrent(issued)) return "stale";

    const hint = deps.readOwnerHint();
    const answeredUser = outcome.kind === "session" ? outcome.user : null;
    if (hint !== issued.hint && answeredUser?.id !== hint) return "drifted";

    let ownerId: string | null;
    let status: AccountStatus;
    let answer: SessionPayload | null = null;

    if (outcome.kind === "session") answer = { user: outcome.user };

    if (answeredUser !== null) {
      ownerId = answeredUser.id;
      status = "verified";
    } else if (hint !== null) {
      // No session, or no answer: the device's queue owner, unverified.
      ownerId = hint;
      status = "offline";
    } else {
      ownerId = null;
      status = "anonymous";
    }

    // The session endpoint rewrites the cookie in the same response, so a
    // verified answer the cookie still disagrees with means the rewrite did
    // not take.
    if (answeredUser !== null) {
      contradictedHint = answeredUser.id === hint ? undefined : hint;
    }

    const ownerChanged = ownerId !== state.ownerId;
    // Only a server answer about this owner may stand for them; an unreachable
    // server leaves the previous answer only while the owner is unchanged.
    if (ownerChanged && answer === null) accepted = null;

    // The document's own first answer, nothing having happened since it
    // opened, names someone other than the cookie it opened with. The page was
    // requested for that owner's session and may hold their props, so it is
    // replaced — unless this tab already reloaded for the same pair moments
    // ago, in which case this document was requested after the server had
    // answered, was rendered for this owner, and only the cookie is stale.
    const firstAnswer = settledOwner === undefined && state.epoch === 0;
    if (firstAnswer && confirmedOwner !== null && ownerId !== confirmedOwner) {
      const reload = deps.claimMismatchReload?.(confirmedOwner, ownerId) ?? true;
      if (!reload) confirmedOwner = ownerId;
    }
    // Verified or offline, this owner's data may now be on screen.
    if (ownerId !== null && confirmedOwner === null) confirmedOwner = ownerId;

    const announce = settledOwner !== undefined && ownerId !== settledOwner;
    settledOwner = ownerId;
    hintPending = false;

    commit(
      { ownerId, epoch: ownerChanged ? state.epoch + 1 : state.epoch, status },
      answer,
      announce,
    );
    return "applied";
  }

  /** One request, bounded by the timeout even if it ignores its signal. */
  async function ask(controller: AbortController): Promise<SessionOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<SessionOutcome>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(UNREACHABLE);
      }, VERIFY_TIMEOUT_MS);
    });

    try {
      return await Promise.race([deps.fetchSession(controller.signal), timedOut]);
    } catch {
      return UNREACHABLE;
    } finally {
      clearTimeout(timer);
    }
  }

  function start(issued: VerificationTicket): Promise<VerificationResult> {
    const record = {
      ticket: issued,
      controller: new AbortController(),
      promise: Promise.resolve<VerificationResult>({ accepted: false, state }),
    };
    flight = record;

    const fly = async (): Promise<VerificationResult> => {
      for (;;) {
        const outcome = await ask(record.controller);
        const applied = apply(record.ticket, outcome);

        if (applied !== "drifted") {
          if (flight === record) flight = null;
          return { accepted: applied === "applied", state };
        }
        // Each retry records the cookie it was asked under, so this settles as
        // soon as the cookie stops changing, and the cookie changes only when
        // an account action completes.
        record.ticket = issue();
        record.controller = new AbortController();
      }
    };

    record.promise = fly();
    return record.promise;
  }

  function complete(issued: VerificationTicket, outcome: SessionOutcome): boolean {
    const applied = apply(issued, outcome);
    if (applied === "drifted") void start(ticket());
    return applied === "applied";
  }

  /**
   * Acts at once when the cookie names someone other than the owner: replaces
   * the document if that owner's data was shown, blocks otherwise. Returns the
   * verification that settles it when one is already under way; null when the
   * caller still has to ask.
   */
  function followHintLocally(
    hint: string | null,
    navigation?: string,
  ): Promise<VerificationResult> | null {
    const joined =
      flight !== null && flight.ticket.hint === hint ? flight.promise : null;
    if (!hintDiffers(hint)) return joined;

    if (confirmedOwner !== null && state.ownerId === confirmedOwner) {
      // Another tab, the time away, or a soft sign-out took away the owner
      // this document showed. There is nobody to tell, and the fresh document
      // asks the server for itself.
      const target = destination ?? navigation ?? deps.currentLocation();
      reloading = true;
      beginTransition({}, false);
      deps.reload(target);
      return Promise.resolve({ accepted: false, state });
    }

    // Nobody's data is on screen — between owners, or a document that opened
    // with no cookie — so it is enough to hold everything until the server
    // says who the cookie's news is about.
    const wasPending = hintPending;
    hintPending = true;
    if (!wasPending) notify();
    return joined;
  }

  return {
    getState: () => state,
    getAcceptedSession: () => accepted,
    isBlocked,
    isCurrent: (ownerId, epoch) =>
      !isBlocked() && state.ownerId === ownerId && state.epoch === epoch,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    begin(options = {}) {
      // The transition's own verification settles the owner from here. Leaving
      // a confirmed owner is fenced by the departure rule, and a public page
      // that begins a sign-in must stay usable if that sign-in fails.
      hintPending = false;
      return beginTransition(options, true);
    },
    ticket,
    complete,
    verify: () => start(ticket()),

    recheck() {
      if (reloading) return Promise.resolve({ accepted: false, state });
      return followHintLocally(deps.readOwnerHint()) ?? start(ticket());
    },

    followOwnerHint(navigation) {
      if (navigation !== undefined) assertSameOriginPath(navigation);
      const hint = deps.readOwnerHint();
      if (reloading || (!hintDiffers(hint) && !hintPending)) return null;
      return followHintLocally(hint, navigation) ?? start(ticket());
    },

    hintDiffers: () => !reloading && hintDiffers(deps.readOwnerHint()),

    replaceDocument(target) {
      assertSameOriginPath(target);
      if (reloading) return;
      reloading = true;
      abandonInFlight();
      notify();
      deps.reload(target);
    },

    stop() {
      abandonInFlight();
      // A new sequence with no request behind it: whatever was in flight now
      // holds a stale ticket.
      sequence += 1;
      latestSequence = sequence;
    },
  };
}
