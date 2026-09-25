import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createAccountCoordinator,
  parseSessionPayload,
  type AccountCoordinatorDeps,
  type SessionOutcome,
} from "@/lib/auth/account-state";
import {
  createMismatchReloadGuard,
  MISMATCH_RELOAD_TTL_MS,
} from "@/lib/auth/mismatch-reload-guard";

/**
 * The account lifecycle is the one place that decides whose data the app may
 * show. These pin its ordering rules: a verification only counts for the epoch
 * it began in, an owner change always moves to a new epoch, the companion
 * cookie is a hint about which local queue to open rather than proof of who is
 * signed in, and a document that showed a server-confirmed owner never renders
 * a different one.
 */

const A = { id: "user-a", username: "a", displayName: "A", isAdmin: false };
const B = { id: "user-b", username: "b", displayName: "B", isAdmin: false };

type Held = { resolve: (outcome: SessionOutcome) => void; signal: AbortSignal };

/** A tab's session storage, which survives the reloads a harness stands for. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

function harness(
  initialHint: string | null,
  tab: { storage?: Storage; now?: () => number } = {},
) {
  let hint = initialHint;
  const held: Held[] = [];
  const storage = tab.storage ?? memoryStorage();
  const deps: AccountCoordinatorDeps = {
    fetchSession: (signal) =>
      new Promise<SessionOutcome>((resolve) => {
        held.push({ resolve, signal });
      }),
    readOwnerHint: () => hint,
    announce: vi.fn(),
    reload: vi.fn(),
    currentLocation: () => "/today",
    claimMismatchReload: createMismatchReloadGuard(() => storage, tab.now),
  };
  const coordinator = createAccountCoordinator(deps);

  return {
    coordinator,
    deps,
    held,
    setHint(next: string | null) {
      hint = next;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("account coordinator", () => {
  it("opens with the cookie's owner as a provisional, unverified owner", () => {
    const { coordinator } = harness("user-a");

    expect(coordinator.getState()).toEqual({
      ownerId: "user-a",
      epoch: 0,
      status: "checking",
    });
    expect(coordinator.isBlocked()).toBe(false);
  });

  it("opens with nobody when there is no cookie", () => {
    const { coordinator } = harness(null);

    expect(coordinator.getState()).toEqual({
      ownerId: null,
      epoch: 0,
      status: "checking",
    });
  });

  it("confirms the same owner without moving to a new epoch", async () => {
    const { coordinator, held, deps } = harness("user-a");

    const pending = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: A });

    await expect(pending).resolves.toMatchObject({ accepted: true });
    expect(coordinator.getState()).toEqual({
      ownerId: "user-a",
      epoch: 0,
      status: "verified",
    });
    expect(coordinator.getAcceptedSession()).toEqual({ user: A });
    // Nothing changed hands, so other tabs have nothing to re-check.
    expect(deps.announce).not.toHaveBeenCalled();
  });

  it("keeps a known offline owner so its local workout still opens", async () => {
    const { coordinator, held } = harness("user-a");

    const pending = coordinator.verify();
    held[0]!.resolve({ kind: "unreachable" });
    await pending;

    expect(coordinator.getState()).toEqual({
      ownerId: "user-a",
      epoch: 0,
      status: "offline",
    });
    expect(coordinator.isBlocked()).toBe(false);
    // An unreachable server answered nothing, so nothing is seeded from it.
    expect(coordinator.getAcceptedSession()).toBeNull();
  });

  it("keeps the queue owner, unverified, when the server no longer holds a session", async () => {
    const { coordinator, held } = harness("user-a");

    const pending = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: null });
    await pending;

    // The reauthentication path needs the queue's owner even though the server
    // has forgotten the session; the cookie still grants nothing on its own.
    expect(coordinator.getState()).toEqual({
      ownerId: "user-a",
      epoch: 0,
      status: "offline",
    });
    expect(coordinator.getAcceptedSession()).toEqual({ user: null });
  });

  it("reports anonymous when neither the server nor the device knows anyone", async () => {
    const { coordinator, held } = harness(null);

    const pending = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: null });
    await pending;

    expect(coordinator.getState()).toEqual({
      ownerId: null,
      epoch: 0,
      status: "anonymous",
    });
  });

  it("discards a verification that began before a transition", async () => {
    const { coordinator, held } = harness("user-a");

    const stale = coordinator.verify();
    coordinator.begin();
    const epochAfterBegin = coordinator.getState().epoch;

    held[0]!.resolve({ kind: "session", user: A });

    await expect(stale).resolves.toMatchObject({ accepted: false });
    expect(coordinator.getState()).toEqual({
      ownerId: null,
      epoch: epochAfterBegin,
      status: "checking",
    });
    // The superseded request was also asked to stop.
    expect(held[0]!.signal.aborted).toBe(true);
  });

  it("discards an older verification that resolves after a newer one", async () => {
    const { coordinator, held } = harness("user-a");

    const first = coordinator.verify();
    const second = coordinator.verify();
    held[1]!.resolve({ kind: "session", user: A });
    await expect(second).resolves.toMatchObject({ accepted: true });

    held[0]!.resolve({ kind: "session", user: B });
    await expect(first).resolves.toMatchObject({ accepted: false });

    expect(coordinator.getState().ownerId).toBe("user-a");
  });

  it("rejects a ticket issued before the epoch moved", () => {
    const { coordinator } = harness("user-a");

    const ticket = coordinator.ticket();
    coordinator.begin();

    expect(coordinator.complete(ticket, { kind: "session", user: B })).toBe(false);
    expect(coordinator.getState().ownerId).toBeNull();
  });

  it("moves to a new epoch whenever the owner changes, and never backwards", async () => {
    const { coordinator, held, deps } = harness(null);
    const epochs = [coordinator.getState().epoch];

    const login = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: A });
    await login;
    epochs.push(coordinator.getState().epoch);

    coordinator.begin();
    epochs.push(coordinator.getState().epoch);

    const back = coordinator.verify();
    held[1]!.resolve({ kind: "session", user: A });
    await back;
    epochs.push(coordinator.getState().epoch);

    for (let index = 1; index < epochs.length; index += 1) {
      expect(epochs[index]!).toBeGreaterThan(epochs[index - 1]!);
    }
    expect(deps.announce).toHaveBeenCalled();
  });

  it("blocks private views from the moment a confirmed owner begins to leave", async () => {
    const { coordinator, held, deps, setHint } = harness("user-a");

    const confirm = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: A });
    await confirm;

    coordinator.begin({ destination: "/login" });

    expect(coordinator.isBlocked()).toBe(true);
    expect(coordinator.isCurrent("user-a", 0)).toBe(false);
    expect(deps.reload).not.toHaveBeenCalled();

    // Signing out clears the companion cookie beside the session.
    setHint(null);
    const signedOut = coordinator.verify();
    held[1]!.resolve({ kind: "session", user: null });
    await signedOut;

    // Settled on someone other than the owner this document showed: only a
    // fresh document may render next, and it goes where the transition asked.
    expect(coordinator.getState().status).toBe("anonymous");
    expect(coordinator.isBlocked()).toBe(true);
    expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/login");
  });

  it("returns to the same owner in a fresh epoch when a transition fails", async () => {
    const { coordinator, held, deps } = harness("user-a");

    const confirm = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: A });
    await confirm;

    coordinator.begin({ destination: "/login" });
    const failedLogout = coordinator.verify();
    held[1]!.resolve({ kind: "session", user: A });
    await failedLogout;

    const state = coordinator.getState();
    expect(state).toMatchObject({ ownerId: "user-a", status: "verified" });
    expect(state.epoch).toBeGreaterThan(0);
    expect(coordinator.isBlocked()).toBe(false);
    expect(coordinator.isCurrent("user-a", state.epoch)).toBe(true);
    expect(deps.reload).not.toHaveBeenCalled();
  });

  it("replaces the document at once when the cookie shows the confirmed owner left", async () => {
    const { coordinator, held, deps, setHint } = harness("user-a");

    const confirm = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: A });
    await confirm;

    // Another tab signed in as B: the companion cookie changed beside the session.
    setHint("user-b");
    void coordinator.recheck();

    // Blocked and replaced synchronously; the fresh document asks the server.
    expect(coordinator.isBlocked()).toBe(true);
    expect(coordinator.getState().ownerId).toBeNull();
    expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/today");
    expect(held).toHaveLength(1);

    // Nothing after that replaces it twice.
    void coordinator.recheck();
    expect(coordinator.followOwnerHint()).toBeNull();
    expect(deps.reload).toHaveBeenCalledOnce();
    expect(deps.announce).not.toHaveBeenCalled();
  });

  it("detects a changed owner even when the cookie still names the old one", async () => {
    const { coordinator, held, deps } = harness("user-a");

    const confirm = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: A });
    await confirm;

    const recheck = coordinator.recheck();
    expect(coordinator.isBlocked()).toBe(false);
    held[1]!.resolve({ kind: "session", user: B });
    await recheck;

    expect(coordinator.isBlocked()).toBe(true);
    expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/today");
  });

  it("replaces a document opened for the cookie's owner when its first answer names someone else", async () => {
    const { coordinator, held, deps } = harness("user-a");

    const pending = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: B });
    await pending;

    // The page may have been server-rendered for A before the session became
    // B; a new scope would still hold A's props, so only a fresh document will do.
    expect(coordinator.isBlocked()).toBe(true);
    expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/today");
  });

  it("replaces it when another tab signs in while the first answer is on its way", async () => {
    const { coordinator, held, deps, setHint } = harness("user-a");

    const pending = coordinator.verify();
    // The other tab's sign-in rewrote both cookies before this answer arrived.
    setHint("user-b");
    held[0]!.resolve({ kind: "session", user: A });
    await vi.waitFor(() => {
      expect(held).toHaveLength(2);
    });
    held[1]!.resolve({ kind: "session", user: B });
    await pending;

    expect(coordinator.isBlocked()).toBe(true);
    expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/today");
  });

  it("replaces it when another tab signs out while the first answer is on its way", async () => {
    const { coordinator, held, deps, setHint } = harness("user-a");

    const pending = coordinator.verify();
    setHint(null);
    held[0]!.resolve({ kind: "session", user: A });
    await vi.waitFor(() => {
      expect(held).toHaveLength(2);
    });
    held[1]!.resolve({ kind: "session", user: null });
    await pending;

    expect(coordinator.getState().status).toBe("anonymous");
    expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/today");
  });

  describe("a cookie the browser will not update", () => {
    it("reloads a tab at most once for the same cookie and answer", async () => {
      const storage = memoryStorage();

      // Every fresh document reads the stuck cookie A and hears B.
      const documents = [
        harness("user-a", { storage }),
        harness("user-a", { storage }),
      ];
      for (const { coordinator, held } of documents) {
        const pending = coordinator.verify();
        held[0]!.resolve({ kind: "session", user: B });
        await pending;
      }

      expect(documents[0]!.deps.reload).toHaveBeenCalledOnce();
      // The second document was requested after the server had answered B, so
      // it was rendered for B: it settles on B instead of reloading again.
      const second = documents[1]!;
      expect(second.deps.reload).not.toHaveBeenCalled();
      expect(second.coordinator.getState()).toMatchObject({
        ownerId: "user-b",
        status: "verified",
      });
      expect(second.coordinator.isBlocked()).toBe(false);
    });

    it("reloads again once the remembered mismatch has expired", async () => {
      const storage = memoryStorage();
      let clock = 1_000;
      const now = () => clock;

      const first = harness("user-a", { storage, now });
      const one = first.coordinator.verify();
      first.held[0]!.resolve({ kind: "session", user: B });
      await one;

      clock += MISMATCH_RELOAD_TTL_MS;
      const later = harness("user-a", { storage, now });
      const two = later.coordinator.verify();
      later.held[0]!.resolve({ kind: "session", user: B });
      await two;

      expect(first.deps.reload).toHaveBeenCalledOnce();
      expect(later.deps.reload).toHaveBeenCalledOnce();
    });

    it("stops acting on a cookie value the server has contradicted", async () => {
      // The session endpoint repairs the cookie on every answer; here the
      // repair never takes, so the cookie keeps saying nobody.
      const { coordinator, held, deps, setHint } = harness(null);

      const first = coordinator.verify();
      held[0]!.resolve({ kind: "session", user: A });
      await first;

      // Navigation and focus neither block nor reload on that value alone.
      expect(coordinator.followOwnerHint()).toBeNull();
      const recheck = coordinator.recheck();
      expect(coordinator.isBlocked()).toBe(false);
      expect(held).toHaveLength(2);
      held[1]!.resolve({ kind: "session", user: A });
      await recheck;
      expect(deps.reload).not.toHaveBeenCalled();
      expect(deps.announce).not.toHaveBeenCalled();

      // A cookie value it has not seen is news again.
      setHint("user-b");
      void coordinator.followOwnerHint();
      expect(coordinator.isBlocked()).toBe(true);
      expect(deps.reload).toHaveBeenCalledOnce();
    });

    it("still leaves when the server itself names someone else", async () => {
      const { coordinator, held, deps } = harness(null);

      const first = coordinator.verify();
      held[0]!.resolve({ kind: "session", user: A });
      await first;

      const recheck = coordinator.recheck();
      held[1]!.resolve({ kind: "session", user: B });
      await recheck;

      expect(coordinator.isBlocked()).toBe(true);
      expect(deps.reload).toHaveBeenCalledOnce();
    });
  });

  it("does not block a public page that begins a sign-in", () => {
    const { coordinator } = harness(null);

    coordinator.begin();

    expect(coordinator.getState()).toEqual({
      ownerId: null,
      epoch: 1,
      status: "checking",
    });
    expect(coordinator.isBlocked()).toBe(false);
  });

  it("coalesces rechecks while one is in flight", () => {
    const { coordinator, held } = harness("user-a");

    void coordinator.recheck();
    void coordinator.recheck();

    expect(held).toHaveLength(1);
  });

  it("times out a verification that never answers and treats it as unreachable", async () => {
    vi.useFakeTimers();
    const { coordinator, held } = harness("user-a");

    const pending = coordinator.verify();
    held[0]!.signal.addEventListener("abort", () =>
      held[0]!.resolve({ kind: "unreachable" }),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;

    expect(held[0]!.signal.aborted).toBe(true);
    expect(coordinator.getState()).toMatchObject({
      ownerId: "user-a",
      status: "offline",
    });
  });

  it("ignores the answer to a verification it abandoned", async () => {
    const { coordinator, held } = harness("user-a");

    const pending = coordinator.verify();
    coordinator.stop();
    held[0]!.resolve({ kind: "session", user: B });

    await expect(pending).resolves.toMatchObject({ accepted: false });
    expect(coordinator.getState().ownerId).toBe("user-a");
  });

  it("reports anonymous when the server is unreachable and the device names nobody", async () => {
    const { coordinator, held } = harness(null);

    const pending = coordinator.verify();
    held[0]!.resolve({ kind: "unreachable" });
    await pending;

    // Offline means a known owner's local queue; with no cookie there is none.
    expect(coordinator.getState()).toEqual({
      ownerId: null,
      epoch: 0,
      status: "anonymous",
    });
  });

  it("times out even when the request ignores its abort signal", async () => {
    vi.useFakeTimers();
    const { coordinator } = harness("user-a");

    // The held request never settles, abort or not.
    const pending = coordinator.verify();
    await vi.advanceTimersByTimeAsync(10_000);

    const settled = await Promise.race([pending, Promise.resolve("still waiting")]);
    expect(settled).toMatchObject({ accepted: true });
    expect(coordinator.getState()).toMatchObject({
      ownerId: "user-a",
      status: "offline",
    });
  });

  it("asks again rather than pair an answer with a cookie that changed while it was asked", async () => {
    const { coordinator, held, setHint } = harness(null);

    const pending = coordinator.verify();
    // Signed out when asked; a sign-in lands before the answer does.
    setHint("user-b");
    held[0]!.resolve({ kind: "session", user: null });

    await vi.waitFor(() => {
      expect(held).toHaveLength(2);
    });
    // Not B-offline on a signed-out answer: the answer predates B's cookie.
    expect(coordinator.getState()).toEqual({
      ownerId: null,
      epoch: 0,
      status: "checking",
    });
    expect(coordinator.getAcceptedSession()).toBeNull();

    held[1]!.resolve({ kind: "session", user: B });
    await expect(pending).resolves.toMatchObject({ accepted: true });
    expect(coordinator.getState()).toMatchObject({
      ownerId: "user-b",
      status: "verified",
    });
    expect(coordinator.getAcceptedSession()).toEqual({ user: B });
  });

  it("accepts an answer that names the account the cookie changed to", async () => {
    const { coordinator, held, setHint } = harness(null);

    // The session endpoint repairs a missing cookie in the same response.
    const pending = coordinator.verify();
    setHint("user-a");
    held[0]!.resolve({ kind: "session", user: A });

    await expect(pending).resolves.toMatchObject({ accepted: true });
    expect(held).toHaveLength(1);
    expect(coordinator.getState()).toMatchObject({
      ownerId: "user-a",
      status: "verified",
    });
  });

  it("reloads when the server names someone else after an offline owner was shown", async () => {
    const { coordinator, held, deps } = harness("user-a");

    // Cold start in airplane mode: A's local workout is on screen.
    const offline = coordinator.verify();
    held[0]!.resolve({ kind: "unreachable" });
    await offline;
    expect(coordinator.getState()).toMatchObject({
      ownerId: "user-a",
      status: "offline",
    });

    const recheck = coordinator.recheck();
    held[1]!.resolve({ kind: "session", user: B });
    await recheck;

    expect(coordinator.isBlocked()).toBe(true);
    expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/today");
  });

  it("settles a fresh document whose cookie names the new owner, online or not", async () => {
    const online = harness("user-b");
    const first = online.coordinator.verify();
    online.held[0]!.resolve({ kind: "session", user: B });
    await first;

    const offline = harness("user-b");
    const cold = offline.coordinator.verify();
    offline.held[0]!.resolve({ kind: "unreachable" });
    await cold;
    const back = offline.coordinator.recheck();
    offline.held[1]!.resolve({ kind: "session", user: B });
    await back;

    for (const { coordinator, deps } of [online, offline]) {
      expect(coordinator.getState()).toMatchObject({
        ownerId: "user-b",
        status: "verified",
      });
      expect(coordinator.isBlocked()).toBe(false);
      expect(deps.reload).not.toHaveBeenCalled();
    }
  });

  it("tells other tabs nothing when a recheck settles back on the owner it began with", async () => {
    const { coordinator, held, deps } = harness("user-a");

    const confirm = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: A });
    await confirm;

    // A focus recheck that finds the session unchanged: same owner, no news.
    const recheck = coordinator.recheck();
    held[1]!.resolve({ kind: "session", user: A });
    await recheck;
    expect(deps.announce).not.toHaveBeenCalled();

    // A transition in this tab is news, told once by the begin; settling back
    // on A adds nothing.
    coordinator.begin();
    const back = coordinator.verify();
    held[2]!.resolve({ kind: "session", user: A });
    await back;
    expect(deps.announce).toHaveBeenCalledOnce();
  });

  it("leaves at once, telling nobody, when the cookie changes before the first answer", async () => {
    const { coordinator, held, deps, setHint } = harness("user-a");

    // Another tab changed accounts while this document was still starting.
    setHint("user-x");
    void coordinator.recheck();

    expect(coordinator.isBlocked()).toBe(true);
    expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/today");
    expect(held).toHaveLength(0);
    // The fresh document asks for itself, and a replacement is not news for
    // other tabs, so two tabs cannot set each other reloading.
    expect(deps.announce).not.toHaveBeenCalled();
  });

  it("does not announce a fresh document's first answer", async () => {
    const { coordinator, held, deps } = harness(null);

    const first = coordinator.verify();
    held[0]!.resolve({ kind: "session", user: A });
    await first;

    expect(deps.announce).not.toHaveBeenCalled();
  });

  describe("following the cookie across in-app navigation", () => {
    it("asks nothing while the cookie agrees with the owner", async () => {
      const { coordinator, held } = harness("user-a");

      const confirm = coordinator.verify();
      held[0]!.resolve({ kind: "session", user: A });
      await confirm;

      expect(coordinator.followOwnerHint()).toBeNull();
      expect(held).toHaveLength(1);
      expect(coordinator.isBlocked()).toBe(false);
    });

    it("blocks at once and asks when the cookie names someone new, even from nobody", async () => {
      const { coordinator, held, deps, setHint } = harness(null);

      const first = coordinator.verify();
      held[0]!.resolve({ kind: "session", user: null });
      await first;

      // A soft registration set the cookie; nothing has asked the server since.
      setHint("user-b");
      const pending = coordinator.followOwnerHint();

      expect(coordinator.isBlocked()).toBe(true);
      expect(held).toHaveLength(2);

      held[1]!.resolve({ kind: "session", user: B });
      await expect(pending).resolves.toMatchObject({ accepted: true });

      expect(coordinator.getState()).toMatchObject({
        ownerId: "user-b",
        status: "verified",
      });
      expect(coordinator.isBlocked()).toBe(false);
      expect(deps.reload).not.toHaveBeenCalled();
    });

    it("leaves a confirmed owner at once when a soft sign-out cleared the cookie", async () => {
      const { coordinator, held, deps, setHint } = harness("user-a");

      const confirm = coordinator.verify();
      held[0]!.resolve({ kind: "session", user: A });
      await confirm;

      setHint(null);
      void coordinator.followOwnerHint();

      // Replaced at the navigation itself, before the next screen takes input.
      expect(coordinator.isBlocked()).toBe(true);
      expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/today");
      expect(held).toHaveLength(1);
    });

    it("replaces the document with the route being navigated to", async () => {
      const { coordinator, held, deps, setHint } = harness("user-a");

      const confirm = coordinator.verify();
      held[0]!.resolve({ kind: "session", user: A });
      await confirm;

      setHint(null);
      void coordinator.followOwnerHint("/login");

      // Not wherever the address bar happened to be when the check ran.
      expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/login");
    });

    it("joins a sign-in's own verification instead of superseding it", async () => {
      const { coordinator, held, setHint } = harness(null);

      const first = coordinator.verify();
      held[0]!.resolve({ kind: "session", user: null });
      await first;

      // The sign-in flow: begin, credentials (which set the cookie), verify.
      coordinator.begin();
      setHint("user-b");
      const signIn = coordinator.verify();
      // Its navigation lands while that answer is still on its way.
      const followed = coordinator.followOwnerHint();

      expect(held).toHaveLength(2);
      expect(held[1]!.signal.aborted).toBe(false);

      held[1]!.resolve({ kind: "session", user: B });
      await expect(signIn).resolves.toMatchObject({ accepted: true });
      await expect(followed).resolves.toMatchObject({ accepted: true });
      expect(coordinator.getState().ownerId).toBe("user-b");
    });
  });

  describe("replacing the document to finish a transition", () => {
    it("replaces it once and blocks private views until it goes", async () => {
      const { coordinator, held, deps } = harness(null);

      const first = coordinator.verify();
      held[0]!.resolve({ kind: "session", user: A });
      await first;

      coordinator.replaceDocument("/today");
      coordinator.replaceDocument("/today");

      expect(coordinator.isBlocked()).toBe(true);
      expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/today");
    });

    it("adds nothing to a replacement a departure already started", async () => {
      const { coordinator, held, deps, setHint } = harness("user-a");

      const confirm = coordinator.verify();
      held[0]!.resolve({ kind: "session", user: A });
      await confirm;

      coordinator.begin({ destination: "/login" });
      setHint(null);
      const signedOut = coordinator.verify();
      held[1]!.resolve({ kind: "session", user: null });
      await signedOut;
      coordinator.replaceDocument("/login");

      expect(deps.reload).toHaveBeenCalledExactlyOnceWith("/login");
    });

    it("refuses a destination that could leave the origin", () => {
      const { coordinator, deps } = harness(null);

      expect(() => coordinator.replaceDocument("//evil.example")).toThrow();
      expect(deps.reload).not.toHaveBeenCalled();
    });
  });

  it("refuses a destination that could leave the origin", () => {
    const { coordinator } = harness(null);

    expect(() => coordinator.begin({ destination: "//evil.example" })).toThrow();
    expect(() => coordinator.begin({ destination: "https://evil.example" })).toThrow();
  });

  it("notifies subscribers on every committed change", () => {
    const { coordinator } = harness("user-a");
    const listener = vi.fn();
    const unsubscribe = coordinator.subscribe(listener);

    coordinator.begin();
    unsubscribe();
    coordinator.begin();

    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("session payload parsing", () => {
  it("accepts a signed-in and a signed-out answer", () => {
    expect(parseSessionPayload({ user: A })).toEqual({ kind: "session", user: A });
    expect(parseSessionPayload({ user: null })).toEqual({
      kind: "session",
      user: null,
    });
  });

  it("treats anything else as no answer at all", () => {
    expect(parseSessionPayload(null)).toEqual({ kind: "unreachable" });
    expect(parseSessionPayload({})).toEqual({ kind: "unreachable" });
    expect(parseSessionPayload({ user: { id: "" } })).toEqual({ kind: "unreachable" });
    expect(parseSessionPayload("<html>")).toEqual({ kind: "unreachable" });
  });
});
