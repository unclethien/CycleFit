import { afterEach, describe, expect, it } from "vitest";
import { MutationObserver, QueryObserver } from "@tanstack/react-query";

import {
  createQueryScopes,
  getQueryClient,
  RetiredQueryClientError,
} from "@/lib/query/client";

/**
 * One QueryClient per (owner, authentication epoch).
 *
 * A request captures the client it started on. If that client could ever be
 * handed to the next account, an old response would land in the new account's
 * cache no matter how carefully keys were cleared. So clients are retired, not
 * reset or reassigned, and a retired client keeps nothing written to it.
 */

const scopes: ReturnType<typeof createQueryScopes>[] = [];

function newScopes() {
  const created = createQueryScopes();
  scopes.push(created);
  return created;
}

afterEach(() => {
  for (const created of scopes.splice(0)) created.dispose();
});

describe("account query scopes", () => {
  it("gives each owner and epoch its own client", () => {
    const registry = newScopes();

    const a0 = registry.enter("user-a", 0);
    expect(registry.enter("user-a", 0)).toBe(a0);

    const b1 = registry.enter("user-b", 1);
    expect(b1.client).not.toBe(a0.client);
    expect(b1.key).not.toBe(a0.key);

    // Coming back to A is a new epoch and a new client, never the retired one.
    const a2 = registry.enter("user-a", 2);
    expect(a2.client).not.toBe(a0.client);
  });

  it("uses one shared client for public state, apart from every account", () => {
    const registry = newScopes();

    const publicScope = registry.enter(null, 0);
    expect(registry.enter(null, 5).client).toBe(publicScope.client);
    expect(registry.enter("user-a", 5).client).not.toBe(publicScope.client);
  });

  it("clears the public client whenever the scope changes", () => {
    const registry = newScopes();
    const publicClient = registry.enter(null, 0).client;
    publicClient.setQueryData(["leaked"], "private");

    registry.enter("user-a", 1);

    expect(publicClient.getQueryData(["leaked"])).toBeUndefined();
  });

  it("retires a client whose query ignores its abort signal", async () => {
    const registry = newScopes();
    const departing = registry.enter("user-a", 0).client;

    let release!: (value: string) => void;
    let signal!: AbortSignal;
    const observer = new QueryObserver(departing, {
      queryKey: ["preferences"],
      queryFn: (context) => {
        signal = context.signal;
        // Deliberately never listens for the abort.
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      },
    });
    const unsubscribe = observer.subscribe(() => {});

    const next = registry.enter("user-b", 1).client;
    unsubscribe();

    expect(signal.aborted).toBe(true);
    expect(departing.getQueryCache().getAll()).toHaveLength(0);

    release("A's preferences");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(departing.getQueryData(["preferences"])).toBeUndefined();
    expect(departing.getQueryCache().getAll()).toHaveLength(0);
    expect(next.getQueryData(["preferences"])).toBeUndefined();
  });

  it("keeps nothing a late continuation writes into a retired client", () => {
    const registry = newScopes();
    const departing = registry.enter("user-a", 0).client;
    registry.enter("user-b", 1);

    departing.setQueryData(["stats"], "A's stats");

    expect(departing.getQueryData(["stats"])).toBeUndefined();
  });

  it("refuses new fetches and mutations on a retired client", async () => {
    const registry = newScopes();
    const departing = registry.enter("user-a", 0).client;
    registry.enter("user-b", 1);

    let fetched = false;
    await expect(
      departing.fetchQuery({
        queryKey: ["inspiration"],
        queryFn: () => {
          fetched = true;
          return "A";
        },
      }),
    ).rejects.toBeInstanceOf(RetiredQueryClientError);
    expect(fetched).toBe(false);

    let wrote = false;
    const mutation = new MutationObserver(departing, {
      mutationFn: () => {
        wrote = true;
        return Promise.resolve("saved");
      },
    });
    await expect(mutation.mutate(undefined)).rejects.toBeInstanceOf(
      RetiredQueryClientError,
    );
    expect(wrote).toBe(false);
  });

  it("lets a mutation already in flight settle without reaching the next client", async () => {
    const registry = newScopes();
    const departing = registry.enter("user-a", 0).client;

    let finish!: () => void;
    const mutation = new MutationObserver(departing, {
      mutationFn: () =>
        new Promise<string>((resolve) => {
          finish = () => resolve("A's settings");
        }),
      onSuccess: (data) => {
        // The captured client is the retired one; this must go nowhere.
        departing.setQueryData(["preferences"], data);
      },
    });
    const settled = mutation.mutate(undefined);
    // The mutation function starts a microtask or two after `mutate`.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const next = registry.enter("user-b", 1).client;
    finish();
    await settled;

    expect(departing.getQueryData(["preferences"])).toBeUndefined();
    expect(next.getQueryData(["preferences"])).toBeUndefined();
  });
});

describe("server query client", () => {
  it("builds a fresh client for every server render", () => {
    expect(getQueryClient()).not.toBe(getQueryClient());
  });
});
