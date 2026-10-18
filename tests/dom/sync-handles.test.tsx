import "fake-indexeddb/auto";

import { act, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import {
  getSyncEngine,
  resetSyncEngine,
  useSyncEngine,
  useSyncHandles,
} from "@/features/offline/sync-engine-provider";
import type { SyncEngineState } from "@/lib/offline/sync-engine";
import { newOperationId } from "@/lib/offline/uuid";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * The engine republishes after every queue change. A component that only needs
 * to hand work to the engine reads the handles and must not render for it; one
 * that shows the label reads the state and must.
 */

let userId: string;

const handleRenders = { count: 0, seen: new Set<unknown>() };
const stateRenders = { count: 0, states: [] as SyncEngineState[] };

function HandlesOnly() {
  const handles = useSyncHandles();
  // An effect without dependencies runs after every commit of this component.
  useEffect(() => {
    handleRenders.count += 1;
    handleRenders.seen.add(handles);
  });
  return null;
}

function WithState() {
  const { state } = useSyncEngine();
  useEffect(() => {
    stateRenders.count += 1;
    stateRenders.states.push(state);
  });
  return null;
}

beforeEach(() => {
  userId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
  handleRenders.count = 0;
  handleRenders.seen.clear();
  stateRenders.count = 0;
  stateRenders.states = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
});

afterEach(() => {
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("sync handles", () => {
  it("does not re-render a handles-only reader when the engine publishes", async () => {
    render(
      <AppSyncProvider>
        <HandlesOnly />
        <WithState />
      </AppSyncProvider>,
      { wrapper: TestAccountProvider },
    );
    const engine = getSyncEngine(userId);
    if (engine === null) throw new Error("expected an engine in this environment");

    await act(async () => {
      await engine.refreshState();
    });
    const handlesBefore = handleRenders.count;
    const stateBefore = stateRenders.count;

    await act(async () => {
      await engine.refreshState();
      await engine.refreshState();
    });

    expect(handleRenders.count).toBe(handlesBefore);
    expect(stateRenders.count).toBeGreaterThan(stateBefore);
    // One object for the whole run, so a dependency array on it never fires.
    expect(handleRenders.seen.size).toBe(1);
  });

  it("keeps one subscription for the life of the component", async () => {
    render(
      <AppSyncProvider>
        <WithState />
      </AppSyncProvider>,
      { wrapper: TestAccountProvider },
    );
    const engine = getSyncEngine(userId);
    if (engine === null) throw new Error("expected an engine in this environment");
    const subscribe = vi.spyOn(engine, "subscribe");

    await act(async () => {
      await engine.refreshState();
      await engine.refreshState();
    });

    // Re-rendering on a publish must not tear the subscription down and attach
    // it again.
    expect(stateRenders.count).toBeGreaterThan(1);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("hands the rows it read to a listener", async () => {
    render(
      <AppSyncProvider>
        <WithState />
      </AppSyncProvider>,
      { wrapper: TestAccountProvider },
    );
    const engine = getSyncEngine(userId);
    if (engine === null) throw new Error("expected an engine in this environment");

    const listener = vi.fn();
    const stop = engine.subscribe(listener);
    await act(async () => {
      await engine.refreshState();
    });
    stop();

    // The engine also publishes on its own start-up reads, so only the shape of
    // every call is pinned: the state, then the rows it was computed from.
    expect(listener).toHaveBeenCalled();
    for (const [state, rows] of listener.mock.calls) {
      expect(state).toMatchObject({ initialized: true });
      expect(rows).toEqual([]);
    }
  });
});
