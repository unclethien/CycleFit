import { vi } from "vitest";

import type { AccountCoordinator, AccountState } from "@/lib/auth/account-state";
import { bindActiveAccount } from "@/lib/auth/active-account";

/**
 * A bound account the test can move, standing in for the account provider.
 *
 * Only the members `src/lib/auth/active-account.ts` reads. `switchTo` behaves
 * like a completed transition: a new owner under a higher epoch, so every
 * snapshot taken before it stops being current. `block` is a transition still
 * under way: no snapshot is current and no private work may start until the
 * next `switchTo`.
 */
export type FakeAccount = {
  coordinator: AccountCoordinator;
  recheck: ReturnType<typeof vi.fn>;
  block(): void;
  switchTo(ownerId: string | null): void;
  unbind(): void;
};

export function bindFakeAccount(ownerId: string | null, epoch = 1): FakeAccount {
  let state: AccountState = {
    ownerId,
    epoch,
    status: ownerId === null ? "anonymous" : "verified",
  };
  let blocked = false;
  const recheck = vi.fn(() => Promise.resolve({ accepted: true, state }));
  const coordinator = {
    getState: () => state,
    isBlocked: () => blocked,
    isCurrent: (owner: string, at: number) =>
      !blocked && state.ownerId === owner && state.epoch === at,
    recheck,
  } as unknown as AccountCoordinator;
  const unbind = bindActiveAccount(coordinator);

  return {
    coordinator,
    recheck,
    block() {
      blocked = true;
    },
    switchTo(next) {
      blocked = false;
      state = {
        ownerId: next,
        epoch: state.epoch + 1,
        status: next === null ? "anonymous" : "verified",
      };
    },
    unbind,
  };
}
