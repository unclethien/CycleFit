"use client";

import type { useRouter } from "next/navigation";

import { signOut } from "@/features/auth/sign-out";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { openConfirm } from "@/features/ui/confirm-sheet";

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many.replace("{n}", String(count));
}

/**
 * What the queue is holding, read when the sheet renders and again whenever the
 * queue changes while the sheet is open, so a drain that finishes behind the
 * question is reflected in the answer.
 *
 * "Everything has reached the server" is only said when the queue was actually
 * read: before IndexedDB has been opened, or when the browser has none, there
 * is no count to trust and the copy says so instead. Changes the server refused
 * are counted apart from those still waiting, because they do not sync on their
 * own when the person signs back in.
 */
function SignOutBody() {
  const { state } = useSyncEngine();

  if (!state.initialized) {
    return <>We could not check for changes that have not synced yet.</>;
  }

  const failed = Math.min(state.failedCount, state.pendingCount);
  const waiting = state.pendingCount - failed;

  if (waiting === 0 && failed === 0) {
    return <>Everything you logged has reached the server.</>;
  }

  return (
    <>
      {waiting > 0
        ? `${plural(waiting, "One change has", "{n} changes have")} not synced yet. ${plural(waiting, "It stays", "They stay")} on this device and sync when you sign back in to this account.`
        : null}
      {waiting > 0 && failed > 0 ? " " : null}
      {failed > 0
        ? `${plural(failed, "One change was", "{n} changes were")} not accepted by the server. ${plural(failed, "It stays", "They stay")} on this device until you retry or discard ${plural(failed, "it", "them")}.`
        : null}
    </>
  );
}

/**
 * Asks before signing out, and says what the queue is holding.
 *
 * Signing out leaves the offline queue where it is — it is the account's own
 * and waits on the device — but a person who sees "sign out" rarely knows that,
 * and changes that have not reached the server yet are exactly what they would
 * worry about. So the count comes first, and what happens to those changes
 * second.
 *
 * `beforeLeaving` runs once the question is answered Yes and before the session
 * is touched, for a screen that guards its own unsaved edits: the browser's
 * "Leave site?" would otherwise appear after the session is already gone. It
 * hands back what to run if signing out did not happen and the page stays.
 */
export function confirmSignOut(
  router: ReturnType<typeof useRouter>,
  beforeLeaving?: () => () => void,
): void {
  openConfirm({
    title: "Sign out?",
    body: <SignOutBody />,
    confirmLabel: "Sign out",
    cancelLabel: "Stay signed in",
    testId: "sign-out-sheet",
    danger: true,
    onConfirm: () => {
      const stay = beforeLeaving?.();
      void signOut(router).then((result) => {
        if (!result.signedOut) stay?.();
      });
    },
  });
}
