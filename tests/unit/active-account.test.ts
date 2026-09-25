import { afterEach, describe, expect, it, vi } from "vitest";

import {
  accountTransitionPending,
  activeAccount,
  assertAccountCurrent,
  bindActiveAccount,
  isAccountCurrent,
  reportAccountMismatch,
  StaleAccountError,
} from "@/lib/auth/active-account";
import type { AccountCoordinator, AccountState } from "@/lib/auth/account-state";

/** Only the members the active-account module reads. */
function fakeCoordinator(
  initial: AccountState,
  blocked = false,
): AccountCoordinator & { set(state: AccountState): void } {
  let state = initial;
  let isBlocked = blocked;
  return {
    getState: () => state,
    isBlocked: () => isBlocked,
    isCurrent: (ownerId, epoch) =>
      !isBlocked && state.ownerId === ownerId && state.epoch === epoch,
    recheck: vi.fn(() =>
      Promise.resolve({ accepted: true, state }),
    ) as AccountCoordinator["recheck"],
    set(next: AccountState) {
      state = next;
      isBlocked = false;
    },
  } as AccountCoordinator & { set(state: AccountState): void };
}

let unbind: (() => void) | null = null;

afterEach(() => {
  unbind?.();
  unbind = null;
});

describe("active account", () => {
  it("has no account before a coordinator is bound", () => {
    expect(activeAccount()).toBeNull();
    expect(isAccountCurrent({ ownerId: "a", epoch: 1 })).toBe(false);
  });

  it("names the bound coordinator's owner and epoch", () => {
    unbind = bindActiveAccount(
      fakeCoordinator({ ownerId: "a", epoch: 3, status: "verified" }),
    );

    expect(activeAccount()).toEqual({ ownerId: "a", epoch: 3 });
  });

  it("has no account while signed out or while a transition blocks", () => {
    unbind = bindActiveAccount(
      fakeCoordinator({ ownerId: null, epoch: 1, status: "anonymous" }),
    );
    expect(activeAccount()).toBeNull();

    unbind();
    unbind = bindActiveAccount(
      fakeCoordinator({ ownerId: "a", epoch: 2, status: "verified" }, true),
    );
    expect(activeAccount()).toBeNull();
  });

  it("tells a transition in progress apart from nobody signed in", () => {
    expect(accountTransitionPending()).toBe(false);

    unbind = bindActiveAccount(
      fakeCoordinator({ ownerId: null, epoch: 1, status: "anonymous" }),
    );
    expect(accountTransitionPending()).toBe(false);

    unbind();
    unbind = bindActiveAccount(
      fakeCoordinator({ ownerId: "a", epoch: 2, status: "verified" }, true),
    );
    expect(accountTransitionPending()).toBe(true);
  });

  it("refuses a snapshot from before the account changed", () => {
    const coordinator = fakeCoordinator({ ownerId: "a", epoch: 1, status: "verified" });
    unbind = bindActiveAccount(coordinator);
    const snapshot = activeAccount();

    coordinator.set({ ownerId: "b", epoch: 2, status: "verified" });

    expect(snapshot).not.toBeNull();
    expect(isAccountCurrent(snapshot!)).toBe(false);
    expect(() => {
      assertAccountCurrent(snapshot);
    }).toThrow(StaleAccountError);
    expect(() => {
      assertAccountCurrent(null);
    }).not.toThrow();
  });

  it("an older binding cannot unbind a newer one", () => {
    const first = fakeCoordinator({ ownerId: "a", epoch: 1, status: "verified" });
    const second = fakeCoordinator({ ownerId: "b", epoch: 1, status: "verified" });
    const unbindFirst = bindActiveAccount(first);
    unbind = bindActiveAccount(second);

    unbindFirst();

    expect(activeAccount()).toEqual({ ownerId: "b", epoch: 1 });
  });

  it("asks the coordinator again on an account mismatch", () => {
    const coordinator = fakeCoordinator({ ownerId: "a", epoch: 1, status: "verified" });
    unbind = bindActiveAccount(coordinator);

    reportAccountMismatch();

    expect(coordinator.recheck).toHaveBeenCalledTimes(1);
  });
});
