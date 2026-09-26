"use client";

import { hashKey, QueryClientProvider } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";

import {
  createAccountCoordinator,
  requestSession,
  SERVER_ACCOUNT_STATE,
  type AccountCoordinator,
  type AccountCoordinatorDeps,
  type AccountState,
  type SessionPayload,
} from "@/lib/auth/account-state";
import { bindActiveAccount } from "@/lib/auth/active-account";
import { replaceDocumentLocation } from "@/lib/auth/document-navigation";
import { createMismatchReloadGuard } from "@/lib/auth/mismatch-reload-guard";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import { createQueryScopes, type QueryScope } from "@/lib/query/client";
import { authKeys } from "@/lib/query/keys";

/**
 * The document's account lifecycle, mounted once at the root.
 *
 * It owns three things together so that none of them can drift from the
 * others: the coordinator (src/lib/auth/account-state.ts), the per-account
 * query clients (src/lib/query/client.ts), and the browser events that should
 * make it ask again.
 *
 * The client below changes exactly when the account scope does, and the tree
 * under it is keyed by that scope, so a screen's local state, its query
 * observers and its captured client all belong to one (owner, epoch). Nothing
 * rendered under this provider can reach another scope's cache.
 *
 * Sign-in, registration and sign-out are account transitions that end in a
 * full-document navigation (src/features/auth/account-transition.ts,
 * src/features/auth/sign-out.ts), so nothing rendered for one session — server
 * props, Next's router cache, module stores — survives into the next. What
 * this provider watches for is everything else: another tab, a restored page,
 * a session that changed behind the document's back. Every in-app navigation
 * compares the companion cookie with the owner, focus, visibility, pageshow
 * and the cross-tab channel ask the server again, and a departure from an
 * owner whose data was shown blocks every screen and replaces the document.
 *
 * Reads no cookies or headers on the server. The shell is prerendered once for
 * everyone and the owner is decided after hydration, so `/today` and `/workout`
 * stay static and the service worker's precached copies stay valid.
 */

/** Other tabs listen here; a message means only "recheck who is signed in". */
export const ACCOUNT_CHANNEL_NAME = "cyclefit-account";

type AccountMessage = { type: "account-changed" };

const ACCOUNT_MESSAGE: AccountMessage = { type: "account-changed" };

function isAccountMessage(data: unknown): data is AccountMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    data.type === ACCOUNT_MESSAGE.type
  );
}

/**
 * Parts of the browser a test may stand in for — the session request, the
 * companion cookie and the document replacement; everything else is the real
 * thing.
 */
export type AccountProviderDeps = Partial<
  Pick<AccountCoordinatorDeps, "fetchSession" | "readOwnerHint" | "reload">
>;

type View = Readonly<{ scope: QueryScope; blocked: boolean }>;

type AccountRuntime = {
  coordinator: AccountCoordinator;
  getView(): View;
  /**
   * Whether a route that just arrived must wait: the router has moved past the
   * last pathname followed and the companion cookie names someone other than
   * the owner — other than a value the server has already contradicted. A
   * read, safe during render.
   */
  holdsNavigation(pathname: string | null): boolean;
  /** Records the pathname, and on a change follows the cookie to its owner. */
  follow(pathname: string | null): void;
  /** Wires the browser triggers; returns their teardown. */
  start(): () => void;
};

function createAccountRuntime(
  overrides: AccountProviderDeps | undefined,
): AccountRuntime {
  const scopes = createQueryScopes();
  let channel: BroadcastChannel | null = null;

  const coordinator = createAccountCoordinator({
    fetchSession: requestSession,
    readOwnerHint: () => readUserIdCookie(),
    announce: () => channel?.postMessage(ACCOUNT_MESSAGE),
    reload: replaceDocumentLocation,
    currentLocation: () => window.location.href,
    claimMismatchReload: createMismatchReloadGuard(() => window.sessionStorage),
    ...overrides,
    onCommit(state, accepted) {
      const scope = scopes.enter(state.ownerId, state.epoch);
      // Observers of the session entry see an answer this coordinator accepted
      // for this scope, or nothing. Only a signed-in answer is seeded:
      // "nobody" stops being true the moment someone signs in, and a fresh
      // copy of it would let a screen mounted after the sign-in skip asking.
      // A signed-out answer for an owner who keeps their scope — a session
      // revoked elsewhere, the cookie still naming their local queue — takes
      // back the signed-in seed it contradicts.
      if (accepted?.user != null) {
        scope.client.setQueryData(authKeys.session(), accepted);
      } else if (accepted !== null) {
        void scope.client.resetQueries({ queryKey: authKeys.session(), exact: true });
      }
    },
  });

  const initial = coordinator.getState();
  let view: View = {
    scope: scopes.enter(initial.ownerId, initial.epoch),
    blocked: false,
  };

  function getView(): View {
    const scope = scopes.current();
    const blocked = coordinator.isBlocked();
    if (scope !== view.scope || blocked !== view.blocked) view = { scope, blocked };
    return view;
  }

  function start(): () => void {
    const recheck = () => void coordinator.recheck();
    const onVisibility = () => {
      if (document.visibilityState === "visible") recheck();
    };
    // A back-forward-cache restore brings back a page frozen while another tab
    // may have changed accounts; the frozen page heard none of it.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) recheck();
    };
    const onMessage = (event: MessageEvent) => {
      if (isAccountMessage(event.data)) recheck();
    };

    channel =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel(ACCOUNT_CHANNEL_NAME)
        : null;
    channel?.addEventListener("message", onMessage);
    window.addEventListener("focus", recheck);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibility);

    void coordinator.verify();

    return () => {
      coordinator.stop();
      window.removeEventListener("focus", recheck);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibility);
      channel?.removeEventListener("message", onMessage);
      channel?.close();
      channel = null;
    };
  }

  /** Undefined until the first commit; the first pathname is the document's own. */
  let followedPath: string | null | undefined;

  function holdsNavigation(pathname: string | null): boolean {
    return (
      followedPath !== undefined &&
      pathname !== followedPath &&
      coordinator.hintDiffers()
    );
  }

  function follow(pathname: string | null): void {
    const first = followedPath === undefined;
    if (pathname === followedPath) return;
    followedPath = pathname;
    // The document's first route is verified by `start`.
    if (!first) void coordinator.followOwnerHint(destinationFor(pathname));
  }

  return { coordinator, getView, holdsNavigation, follow, start };
}

/**
 * Where a replacement triggered by this navigation should land: the route the
 * router is going to, with its query when the address bar already shows that
 * route. Handed over explicitly rather than read from `location`, which Next
 * may not have updated yet when the layout effect runs.
 */
function destinationFor(pathname: string | null): string | undefined {
  if (pathname === null || !pathname.startsWith("/") || pathname.startsWith("//")) {
    return undefined;
  }
  return window.location.pathname === pathname
    ? `${pathname}${window.location.search}`
    : pathname;
}

/** The mounted document's coordinator, for transitions begun outside React. */
let documentCoordinator: AccountCoordinator | null = null;

/**
 * The coordinator of the provider mounted in this document, or null outside
 * one. For flows that start from a plain function — sign-out is called from
 * several screens with only a router in hand.
 */
export function documentAccountCoordinator(): AccountCoordinator | null {
  return documentCoordinator;
}

function bindDocumentCoordinator(coordinator: AccountCoordinator): () => void {
  const unbindActive = bindActiveAccount(coordinator);
  documentCoordinator = coordinator;
  return () => {
    unbindActive();
    if (documentCoordinator === coordinator) documentCoordinator = null;
  };
}

const AccountContext = createContext<AccountRuntime | null>(null);

function useAccountRuntime(): AccountRuntime {
  const runtime = useContext(AccountContext);
  if (runtime === null) {
    throw new Error("Account state is only available under <AccountProvider>.");
  }
  return runtime;
}

export function AccountProvider({
  children,
  deps,
}: {
  children: ReactNode;
  deps?: AccountProviderDeps;
}) {
  // One runtime per mount: per request on the server, once per document in the
  // browser. Never a module singleton, which a server would share across users.
  const [runtime] = useState(() => createAccountRuntime(deps));

  // The same snapshot for hydration as after it. The scope is not markup — a
  // query client renders nothing by itself — so hydrating straight into the
  // cookie owner's scope avoids remounting the whole tree once hydration ends.
  const view = useSyncExternalStore(
    runtime.coordinator.subscribe,
    runtime.getView,
    runtime.getView,
  );

  // Layout, not passive: account-bound code outside React — request helpers,
  // polling loops — must find the owner from the first passive effect of any
  // screen below, and those run before this component's own passive effects.
  useLayoutEffect(() => bindDocumentCoordinator(runtime.coordinator), [runtime]);

  useEffect(() => runtime.start(), [runtime]);

  // The session entry is the coordinator's seed, not a query anyone fetches.
  // A screen that invalidates it — a rename saved in settings — is saying the
  // server's answer changed, so the coordinator asks again and reseeds it;
  // otherwise the greeting would keep the old name until the next focus.
  useEffect(() => {
    const sessionHash = hashKey(authKeys.session());
    return view.scope.client.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "invalidate" &&
        event.query.queryHash === sessionHash
      ) {
        void runtime.coordinator.recheck();
      }
    });
  }, [runtime, view.scope]);

  const pathname = usePathname();
  // The route that just arrived does not mount under the old scope while the
  // cookie says the account changed — not even for the one commit before the
  // effect below blocks it, because its effects would already have run.
  const holding = runtime.holdsNavigation(pathname);

  // Layout, not passive: the block lands before the new route paints.
  useLayoutEffect(() => runtime.follow(pathname), [pathname, runtime]);

  return (
    <AccountContext.Provider value={runtime}>
      <QueryClientProvider key={view.scope.key} client={view.scope.client}>
        {view.blocked || holding ? <AccountSwitchNotice /> : children}
      </QueryClientProvider>
    </AccountContext.Provider>
  );
}

/** Shown in place of everything while one account's screens make way for the next. */
function AccountSwitchNotice() {
  return (
    <main className="nx-page">
      <p role="status" className="nx-boxnote">
        Checking which account is signed in…
      </p>
    </main>
  );
}

/**
 * The current account, subscribed.
 *
 * During the server render and hydration this is `SERVER_ACCOUNT_STATE` —
 * nobody — so markup that depends on the owner matches the prerendered shell;
 * the owner arrives in the render straight after.
 */
export function useAccount(): AccountState {
  const { coordinator } = useAccountRuntime();
  return useSyncExternalStore(
    coordinator.subscribe,
    coordinator.getState,
    () => SERVER_ACCOUNT_STATE,
  );
}

/**
 * The server's last answer for the current owner, subscribed: its user when it
 * confirmed a session, `{user: null}` when it said nobody is signed in, and
 * null when it has not answered for this owner — including while offline.
 * For what the account shows about itself, such as the name in a greeting;
 * who the owner is comes from `useAccount()`.
 */
export function useAccountSession(): SessionPayload | null {
  const { coordinator } = useAccountRuntime();
  return useSyncExternalStore(
    coordinator.subscribe,
    coordinator.getAcceptedSession,
    () => null,
  );
}

/** The transition operations, for sign-in, sign-out and reauthentication flows. */
export function useAccountCoordinator(): AccountCoordinator {
  return useAccountRuntime().coordinator;
}
