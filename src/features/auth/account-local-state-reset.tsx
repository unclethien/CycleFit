"use client";

import { useLayoutEffect } from "react";

import { useAccountCoordinator } from "@/features/auth/account-provider";
import { resetCoachForAccountChange } from "@/features/coach/coach-panel-store";
import { clearAccountUi } from "@/features/ui/sheet-store";
import { applyAppearance, readStoredAppearance } from "@/features/ui/theme";
import type { AccountCoordinator } from "@/lib/auth/account-state";
import { clearOnboardingDraft } from "@/lib/onboarding/draft-storage";

/**
 * Empties the module stores that outlive a screen whenever the account owner
 * changes: the sheet stack and the toast, the coach panel, and the painted
 * theme.
 *
 * The account provider remounts every screen under a new scope, which takes
 * React state and query observers with it. These stores are not screens. A
 * sheet holds a closure its opener rendered, the toast a line some
 * continuation wrote, the coach panel a cycle and a `/coach` registration, and
 * the page's colours the last account's choice. A departure from an account
 * whose data was shown replaces the document and so discards them anyway, but
 * the owner also changes without a reload — a sign-in from a public page, a
 * transition that began and then settled back — and the stores must be empty
 * before the next owner's tree renders from them.
 *
 * So this listens to the coordinator itself rather than rendering from
 * `useAccount()`: its listeners run inside the commit that changes the owner,
 * before React renders anything for the new one. The subscription is kept for
 * the document's coordinator rather than for this component, because the
 * component unmounts whenever the provider blocks private views — which is
 * exactly while a departing account's continuations may still be landing —
 * and remounts with every scope.
 *
 * Every change of owner counts, including to and from nobody: the screens that
 * opened a sheet are gone either way, and the next owner must not inherit what
 * they left. The document's first owner is recorded, not reset: whatever the
 * stores hold then was restored for it.
 */
export function AccountLocalStateReset() {
  const coordinator = useAccountCoordinator();

  // Layout, not passive: the provider's own navigation check runs in a layout
  // effect and can change the owner, and a child's layout effect runs first.
  useLayoutEffect(() => {
    followOwner(coordinator);
  }, [coordinator]);

  return null;
}

type Followed = { coordinator: AccountCoordinator; unsubscribe: () => void };

/** The coordinator whose owner the stores follow; one per document. */
let followed: Followed | null = null;

function followOwner(coordinator: AccountCoordinator): void {
  if (followed?.coordinator === coordinator) return;

  // A new coordinator is a new provider — a remounted root, or a test.
  followed?.unsubscribe();

  let owner = coordinator.getState().ownerId;
  const unsubscribe = coordinator.subscribe(() => {
    const next = coordinator.getState().ownerId;
    if (next === owner) return;
    owner = next;
    resetAccountLocalState(next);
  });
  followed = { coordinator, unsubscribe };
}

/** What a fresh document would hold for `ownerId`. */
function resetAccountLocalState(ownerId: string | null): void {
  clearAccountUi();
  resetCoachForAccountChange();
  clearOnboardingDraft();
  // Repainted from the mirror only when it is this owner's, exactly as the
  // pre-paint script would; nobody, or anyone else, gets the defaults until
  // their own profile is read.
  applyAppearance(readStoredAppearance(ownerId));
}
