"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";

import { CoachConversation } from "@/features/coach/coach-conversation";
import { CoachDock, type CoachView } from "@/features/coach/coach-dock";
import { resetCoachContext, useCoachPanel } from "@/features/coach/coach-panel-store";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import { DEFAULT_COACH_PREFERENCES } from "@/lib/coach/preferences";
import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys, coachKeys, onboardingKeys } from "@/lib/query/keys";
import type { SessionUser } from "@/server/auth/session";

/**
 * The one coach conversation this tab has, and the two ways it is presented.
 *
 * Mounted by the `(app)` layout, which survives client navigation. The panel
 * and the `/coach` route are not two screens holding two conversations: they
 * are the same subtree inside the same frame, with different classes, different
 * chrome and a different landmark role. Nothing is unmounted, re-keyed or moved
 * between containers when the presentation changes, so an unsent message, a
 * reply being generated and a review waiting for approval all survive
 * expanding, minimizing and walking to another screen.
 *
 * That is also why there can only be one of it. Two mounts meant two thread
 * lists, two senders and two approval paths for the same account, and the one
 * that happened to be on screen decided which of them the user was talking to.
 *
 * It costs nothing until it is asked for: the conversation is mounted by the
 * first panel opening or by arriving on `/coach`, and never unmounted after
 * that — not while minimized, not on the logger, and not when the deployment's
 * status read fails. A screen nobody asked the coach on still reads no
 * conversation.
 *
 * Nothing here is a server read. The layout stays free of `cookies()` and
 * `headers()` so `/today` and `/workout` remain prerenderable shells
 * (PWA.md §2); what only the server could know arrives from the `/coach` page
 * through the panel store, and everything else is the same client status query
 * `/today` makes.
 */

/** Routes that own their own coach surface, or their own bottom corner. */
const EXCLUDED = ["/coach", "/workout"] as const;

const subscribeToNothing = () => () => {};
const noUser = () => null;

function ownsItsCorner(pathname: string): boolean {
  return EXCLUDED.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

/** The deployment's answer about the coach, once it has given one. */
type CoachFacts = { coachName: string; aiEnabled: boolean };

export function CoachHost() {
  const pathname = usePathname();
  const { open, cycleId, pendingProposal, route } = useCoachPanel();
  const queryClient = useQueryClient();

  /*
   * The cookie, not the session query: this is the read the tab bar makes, and
   * the server render has no cookie at all. A null first snapshot means the
   * host renders nothing during hydration and fills in after it, which is what
   * keeps the prerendered shells free of a mismatch.
   */
  const cookieUserId = useSyncExternalStore(
    subscribeToNothing,
    readUserIdCookie,
    noUser,
  );

  /*
   * Identity is watched, not sampled.
   *
   * The cookie read above has no subscription of its own, so on its own it
   * notices an account change only when something else happens to re-render
   * this component — which is exactly the window in which the wrong person's
   * conversation is on screen. The two things that actually announce a change
   * are observed instead: this query entry, which reauthentication writes the
   * verified session into and every session read refreshes, and the `/coach`
   * page's own registration below, which carries an id the server checked.
   *
   * Disabled because it observes rather than asks. The screens that need the
   * session fetch it; a dock that fetched it too would be a second request per
   * navigation for an answer it does not need on its own.
   */
  const session = useQuery({
    queryKey: authKeys.session(),
    queryFn: () => fetchJson<{ user: SessionUser | null }>("/api/auth/session"),
    enabled: false,
    retry: false,
  });

  const identity = route?.userId ?? session.data?.user?.id ?? cookieUserId;

  const status = useQuery({
    queryKey: onboardingKeys.status(),
    queryFn: () =>
      fetchJson<{
        onboarded: boolean;
        unitSystem: "imperial" | "metric";
        coachName?: string;
        aiEnabled?: boolean;
      }>("/api/onboarding/status"),
    // `/coach` already carries a server's answer to both of these, so the route
    // stops asking as soon as it has registered. Leaving it does not flicker
    // back to the default: the answer below is remembered, not re-read.
    enabled: identity !== null && route === null,
    retry: false,
  });

  const answered: CoachFacts | null =
    route !== null
      ? { coachName: route.coachName, aiEnabled: route.aiEnabled }
      : status.data === undefined
        ? null
        : {
            coachName: status.data.coachName ?? DEFAULT_COACH_PREFERENCES.coachName,
            aiEnabled: status.data.aiEnabled === true,
          };

  const [owner, setOwner] = useState<string | null>(identity);
  const [mounted, setMounted] = useState(false);
  /*
   * A panel the last account left open is not an invitation from this one.
   * Closing it is the cleanup below, and that runs a commit later — a commit in
   * which someone else's coach would otherwise have been on screen, asking the
   * server for a thread list nobody wanted. So the inherited flag is ignored
   * outright until it goes down and is raised again by a real tap.
   */
  const [inherited, setInherited] = useState(false);
  /*
   * The deployment's answer is remembered rather than read live, so losing it
   * cannot take the conversation with it. A status refetch that fails — the
   * ordinary case on a phone that walked out of signal — would otherwise read
   * as "this deployment has no coach" and unmount a review the user is halfway
   * through approving.
   */
  const [known, setKnown] = useState<CoachFacts | null>(answered);

  const identityChanged = identity !== owner;

  // Adjusted during render, the pattern the logger's focus seed and the active
  // session already use here: the account that changed must not reach a commit.
  if (identityChanged) {
    setOwner(identity);
    setMounted(false);
    setKnown(null);
    setInherited(open);
  } else {
    if (answered !== null && !same(known, answered)) setKnown(answered);
    if (inherited && !open) setInherited(false);
  }

  const view: CoachView = route !== null ? "route" : "panel";
  const panelOpen = open && !inherited;
  const wanted = view === "route" || panelOpen;
  if (!identityChanged && wanted && identity !== null && !mounted) setMounted(true);

  /*
   * The departing account's conversation leaves with it.
   *
   * Cancel first, so a thread read already in flight cannot repopulate the
   * cache after it is emptied, then remove everything under this account's
   * coach keys — and nothing else. The offline queue is deliberately untouched:
   * it is one database per user, it holds work this person has not synced, and
   * it is theirs to come back to.
   */
  useEffect(() => {
    if (owner === null) return undefined;

    return () => {
      void queryClient.cancelQueries({ queryKey: coachKeys.owner(owner) });
      queryClient.removeQueries({ queryKey: coachKeys.owner(owner) });
      resetCoachContext();
    };
  }, [owner, queryClient]);

  const coachName = known?.coachName ?? DEFAULT_COACH_PREFERENCES.coachName;
  const aiEnabled = known?.aiEnabled ?? false;
  const corner = ownsItsCorner(pathname);

  // A deployment with no model behind the coach offers no bubble and no panel
  // at all. `/coach` is the exception: someone who typed the address is owed
  // the explanation rather than an empty screen.
  if (owner === null || (!aiEnabled && view !== "route")) return null;

  return (
    <CoachDock
      view={view}
      coachName={coachName}
      pendingProposal={pendingProposal}
      bubbleHidden={!aiEnabled || view === "route" || corner}
      frameHidden={view === "route" ? false : !(panelOpen && !corner)}
    >
      {mounted ? (
        <CoachConversation
          key={owner}
          userId={owner}
          coachName={coachName}
          aiEnabled={aiEnabled}
          cycleId={cycleId}
        />
      ) : null}
    </CoachDock>
  );
}

function same(a: CoachFacts | null, b: CoachFacts): boolean {
  return a !== null && a.coachName === b.coachName && a.aiEnabled === b.aiEnabled;
}
