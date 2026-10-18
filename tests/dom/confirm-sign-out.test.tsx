import { act, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { confirmSignOut } from "@/features/auth/confirm-sign-out";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";

/**
 * What the sign-out question says the queue is holding. It must never claim
 * "everything has reached the server" on the strength of a count nobody read,
 * and a change the server refused does not sync on its own, so it is not
 * counted with the ones that are only waiting.
 */

const queue = vi.hoisted(() => ({
  state: { initialized: true, pendingCount: 0, failedCount: 0 },
  listeners: new Set<() => void>(),
}));
// Subscribed like the real hook, which re-renders its reader when the queue moves.
vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => ({
    state: useSyncExternalStore(
      (listener) => {
        queue.listeners.add(listener);
        return () => queue.listeners.delete(listener);
      },
      () => queue.state,
      () => queue.state,
    ),
  }),
}));
vi.mock("@/features/auth/sign-out", () => ({ signOut: vi.fn() }));

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() } as never;

function setQueue(state: Partial<typeof queue.state>): void {
  queue.state = { initialized: true, pendingCount: 0, failedCount: 0, ...state };
  for (const listener of queue.listeners) listener();
}

function openQuestion(): HTMLElement {
  render(<Sheets />);
  act(() => confirmSignOut(router));
  return screen.getByRole("dialog", { name: "Sign out?" });
}

beforeEach(() => {
  resetUi();
  setQueue({});
});

afterEach(() => {
  resetUi();
});

describe("the sign-out question", () => {
  it("says everything has synced only when an empty queue was actually read", () => {
    const dialog = openQuestion();

    expect(dialog.textContent).toContain(
      "Everything you logged has reached the server.",
    );
  });

  it("says it could not check when the queue was never read or the browser has none", () => {
    setQueue({ initialized: false });
    const dialog = openQuestion();

    expect(dialog.textContent).toContain(
      "We could not check for changes that have not synced yet.",
    );
    expect(dialog.textContent).not.toContain("reached the server");
  });

  it("counts the changes that are still waiting", () => {
    setQueue({ pendingCount: 3 });
    const dialog = openQuestion();

    expect(dialog.textContent).toContain("3 changes have not synced yet");
    expect(dialog.textContent).toContain("sync when you sign back in");
  });

  it("counts the changes the server refused apart, and does not promise they sync", () => {
    setQueue({ pendingCount: 1, failedCount: 1 });
    const dialog = openQuestion();

    expect(dialog.textContent).not.toContain("not synced yet");
    expect(dialog.textContent).toContain("One change was not accepted by the server");
    expect(dialog.textContent).toContain("until you retry or discard it");
    expect(dialog.textContent).not.toContain("sync when you sign back in");
  });

  it("says both when some wait and some were refused", () => {
    setQueue({ pendingCount: 5, failedCount: 2 });
    const dialog = openQuestion();

    expect(dialog.textContent).toContain("3 changes have not synced yet");
    expect(dialog.textContent).toContain("2 changes were not accepted by the server");
  });

  it("follows the queue while the question is open", () => {
    setQueue({ pendingCount: 2 });
    render(<Sheets />);
    act(() => confirmSignOut(router));
    expect(screen.getByRole("dialog").textContent).toContain(
      "2 changes have not synced",
    );

    // The drain finished behind the question.
    act(() => setQueue({ pendingCount: 0 }));

    expect(screen.getByRole("dialog").textContent).toContain(
      "Everything you logged has reached the server.",
    );
  });
});
