import type { useRouter } from "next/navigation";

import { signOut } from "@/features/auth/sign-out";
import { openConfirm } from "@/features/ui/confirm-sheet";

/**
 * Asks before signing out, and says what the queue is holding.
 *
 * Signing out leaves the offline queue where it is — it is the account's own
 * and waits on the device — but a person who sees "sign out" rarely knows that,
 * and changes that have not reached the server yet are exactly what they would
 * worry about. So the count comes first, and what happens to those changes
 * second.
 */
export function confirmSignOut(
  router: ReturnType<typeof useRouter>,
  pendingCount: number,
): void {
  const waiting =
    pendingCount === 0
      ? "Everything you logged has reached the server."
      : `${pendingCount === 1 ? "One change has" : `${String(pendingCount)} changes have`} not synced yet. ${pendingCount === 1 ? "It stays" : "They stay"} on this device and sync when you sign back in to this account.`;

  openConfirm({
    title: "Sign out?",
    body: waiting,
    confirmLabel: "Sign out",
    cancelLabel: "Stay signed in",
    testId: "sign-out-sheet",
    danger: true,
    onConfirm: () => void signOut(router),
  });
}
