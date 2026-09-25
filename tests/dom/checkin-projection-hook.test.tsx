import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCheckinProjection } from "@/features/today/use-checkin-projection";
import { EXPECTED_OWNER_HEADER } from "@/lib/auth/expected-owner";
import {
  CHECKIN_FIELDS,
  editCheckinDraft,
  emptyCheckinDraft,
  mergeCheckinDraft,
  type FieldAnswer,
} from "@/lib/checkins/projection";
import type { CheckinRead } from "@/lib/checkins/contract";
import { createOfflineDb, offlineDatabaseName, type OfflineDb } from "@/lib/offline/db";
import { CHECKIN_QUEUE_GROUP, enqueueOperation, removeOp } from "@/lib/offline/queue";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

/**
 * The check-in read as an editor would hold it: a server answer that can land
 * late, a queue that can change under it, and a person typing the whole time.
 *
 * The harness below is the smallest editor that uses the contract the way it is
 * documented — a draft merged from the projection during render, with edited
 * fields left alone. What is under test is the hook's keying and the merge's
 * refusal, not the harness.
 */

const USER_A = "01936b3c-0000-7000-8000-0000000000a1";
const USER_B = "01936b3c-0000-7000-8000-0000000000b1";
const DATE = "2026-09-23";
const NEXT_DATE = "2026-09-24";

const listeners = new Set<() => void>();

const sync = vi.hoisted(() => ({
  db: null as OfflineDb | null,
  queueOwnerId: null as string | null,
  engine: null as unknown,
  state: {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  },
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

type OpenRequest = {
  url: string;
  init: RequestInit | undefined;
  answer: (read: CheckinRead) => void;
  refuse: (status: number) => void;
};

let requests: OpenRequest[] = [];
let account: FakeAccount | null = null;
let opened: OfflineDb[] = [];

function openDb(userId: string): OfflineDb {
  const db = createOfflineDb(`${offlineDatabaseName(userId)}-${crypto.randomUUID()}`);
  opened.push(db);
  return db;
}

beforeEach(() => {
  requests = [];
  listeners.clear();
  sync.engine = {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          requests.push({
            url,
            init,
            answer: (read) =>
              resolve(
                new Response(JSON.stringify(read), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                }),
              ),
            refuse: (status) =>
              resolve(
                new Response(JSON.stringify({ error: "refused" }), {
                  status,
                  headers: { "content-type": "application/json" },
                }),
              ),
          });
        }),
    ),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  account?.unbind();
  account = null;
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

function describeAnswer(answer: FieldAnswer<number | string>): string {
  if (answer.kind === "unknown") return "unknown";
  if (answer.kind === "empty") return "empty";
  return String(answer.value);
}

function Editor({ date }: { date: string }) {
  const { projection, baseline } = useCheckinProjection(date);
  const owner = sync.queueOwnerId ?? "nobody";
  const [draft, setDraft] = useState(() => emptyCheckinDraft(owner, date));

  // Another day or another account is another draft; neither inherits edits.
  const current =
    draft.date === date && draft.ownerId === owner
      ? draft
      : emptyCheckinDraft(owner, date);
  const merged = projection ? mergeCheckinDraft(current, projection) : current;
  if (merged !== draft) setDraft(merged);

  return (
    <>
      <p data-testid="baseline">{baseline}</p>
      {CHECKIN_FIELDS.map((field) => (
        <p key={field} data-testid={`field-${field}`}>
          {describeAnswer(merged.fields[field])}
        </p>
      ))}
      <button
        type="button"
        onClick={() =>
          setDraft(editCheckinDraft(merged, "energy", { kind: "value", value: 5 }))
        }
      >
        Edit energy
      </button>
    </>
  );
}

function renderEditor(date: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
  );
  const view = render(wrap(<Editor date={date} />));
  return {
    queryClient,
    rerender: (next: string) => view.rerender(wrap(<Editor date={next} />)),
  };
}

function stored(date: string, energy: number, soreness: number | null): CheckinRead {
  return {
    date,
    checkin: { energy, soreness, sleepQuality: null, notes: null },
    bodyweightKg: 80,
  };
}

/** Lets anything the last answer set off happen before a test looks. */
async function settle(): Promise<void> {
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

async function nextRequest(count: number): Promise<OpenRequest> {
  await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(count));
  return requests[count - 1] as OpenRequest;
}

function field(name: string): string | null {
  return screen.getByTestId(`field-${name}`).textContent;
}

describe("useCheckinProjection", () => {
  it("does not let a late answer replace a field the person has edited", async () => {
    account = bindFakeAccount(USER_A);
    sync.queueOwnerId = USER_A;
    sync.db = openDb(USER_A);
    const user = userEvent.setup();

    renderEditor(DATE);
    const read = await nextRequest(1);
    expect(read.url).toBe(`/api/checkins/${DATE}`);
    expect(field("energy")).toBe("unknown");

    await user.click(screen.getByRole("button", { name: "Edit energy" }));
    expect(field("energy")).toBe("5");

    await act(async () => read.answer(stored(DATE, 2, 3)));

    await waitFor(() => expect(field("soreness")).toBe("3"));
    expect(field("energy")).toBe("5");
    expect(field("notes")).toBe("empty");
    expect(field("bodyweightKg")).toBe("80");
  });

  it("does not apply a late answer to a different date", async () => {
    account = bindFakeAccount(USER_A);
    sync.queueOwnerId = USER_A;
    sync.db = openDb(USER_A);

    const view = renderEditor(DATE);
    const first = await nextRequest(1);

    view.rerender(NEXT_DATE);
    const second = await nextRequest(2);
    expect(second.url).toBe(`/api/checkins/${NEXT_DATE}`);

    await act(async () => first.answer(stored(DATE, 2, 3)));
    // Let whatever the stale answer would have done happen before looking.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(field("energy")).toBe("unknown");
    expect(field("soreness")).toBe("unknown");

    await act(async () => second.answer(stored(NEXT_DATE, 1, null)));
    await waitFor(() => expect(field("energy")).toBe("1"));
    expect(field("soreness")).toBe("empty");
  });

  it("does not apply a late answer to a different owner", async () => {
    account = bindFakeAccount(USER_A);
    sync.queueOwnerId = USER_A;
    sync.db = openDb(USER_A);

    const view = renderEditor(DATE);
    const first = await nextRequest(1);
    expect(new Headers(first.init?.headers).get(EXPECTED_OWNER_HEADER)).toBe(USER_A);

    // The account changes with A's read still open.
    account.switchTo(USER_B);
    sync.queueOwnerId = USER_B;
    sync.db = openDb(USER_B);
    view.rerender(DATE);

    const second = await nextRequest(2);
    expect(new Headers(second.init?.headers).get(EXPECTED_OWNER_HEADER)).toBe(USER_B);

    await act(async () => first.answer(stored(DATE, 2, 3)));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(field("energy")).toBe("unknown");
    expect(field("soreness")).toBe("unknown");

    await act(async () => second.answer(stored(DATE, 4, 1)));
    await waitFor(() => expect(field("energy")).toBe("4"));
    expect(field("soreness")).toBe("1");
  });

  it("shows a queued answer, and forgets a stale baseline once that answer leaves the queue", async () => {
    account = bindFakeAccount(USER_A);
    sync.queueOwnerId = USER_A;
    const db = openDb(USER_A);
    sync.db = db;
    const queued = await enqueueOperation(db, {
      operation: {
        operationId: "01936b3c-0000-7000-8000-000000000101",
        kind: "checkin",
        entityId: "01936b3c-0000-7000-8000-000000000201",
        payload: { date: DATE, energy: 4 },
      },
      queueGroup: CHECKIN_QUEUE_GROUP,
    });

    renderEditor(DATE);
    const first = await nextRequest(1);
    await act(async () => first.answer(stored(DATE, 2, 3)));

    // The server has not heard of the queued answer yet; the device has.
    await waitFor(() => expect(field("energy")).toBe("4"));
    expect(field("soreness")).toBe("3");

    // Delivered: the engine drops the row and says so. The baseline was asked
    // for before that, so it cannot say whether energy is now 4 or still 2.
    await removeOp(db, queued.seq);
    act(() => {
      for (const listener of listeners) listener();
    });

    await waitFor(() => expect(field("energy")).toBe("unknown"));
    expect(field("soreness")).toBe("3");

    // …until a read that began after the departure answers it.
    const second = await nextRequest(2);
    await act(async () => second.answer(stored(DATE, 4, 3)));
    await waitFor(() => expect(field("energy")).toBe("4"));
  });

  it("asks again once for a departure, not once per failed answer", async () => {
    account = bindFakeAccount(USER_A);
    sync.queueOwnerId = USER_A;
    const db = openDb(USER_A);
    sync.db = db;
    const queued = await enqueueOperation(db, {
      operation: {
        operationId: "01936b3c-0000-7000-8000-000000000102",
        kind: "checkin",
        entityId: "01936b3c-0000-7000-8000-000000000202",
        payload: { date: DATE, energy: 4 },
      },
      queueGroup: CHECKIN_QUEUE_GROUP,
    });

    renderEditor(DATE);
    const first = await nextRequest(1);
    await act(async () => first.answer(stored(DATE, 2, 3)));
    await waitFor(() => expect(field("energy")).toBe("4"));

    await removeOp(db, queued.seq);
    act(() => {
      for (const listener of listeners) listener();
    });

    // The re-ask is refused. The old answer is kept and the read goes idle
    // again; that must not read as a reason to ask a third time.
    const second = await nextRequest(2);
    await act(async () => second.refuse(400));
    await settle();
    await settle();

    expect(requests).toHaveLength(2);
    expect(field("energy")).toBe("unknown");
    expect(field("soreness")).toBe("3");
  });

  it("does not count an answer for another day as loaded, or ask it again", async () => {
    account = bindFakeAccount(USER_A);
    sync.queueOwnerId = USER_A;
    sync.db = openDb(USER_A);

    renderEditor(DATE);
    const read = await nextRequest(1);
    expect(screen.getByTestId("baseline").textContent).toBe("loading");

    await act(async () => read.answer(stored(NEXT_DATE, 2, 3)));

    await waitFor(() =>
      expect(screen.getByTestId("baseline").textContent).toBe("unavailable"),
    );
    expect(field("energy")).toBe("unknown");
    await settle();
    expect(requests).toHaveLength(1);
  });

  it("does not send a read keyed for one owner while another is signed in", async () => {
    // Mid-switch: the queue still names A, the bound account is already B.
    account = bindFakeAccount(USER_B);
    sync.queueOwnerId = USER_A;
    sync.db = openDb(USER_A);

    renderEditor(DATE);
    await waitFor(() =>
      expect(screen.getByTestId("baseline").textContent).toBe("unavailable"),
    );
    await settle();

    // Sent as B, the answer would be B's check-in filed under A's key.
    expect(requests).toHaveLength(0);
    expect(field("energy")).toBe("unknown");
  });

  it("reports nothing at all while nobody owns the queue", () => {
    account = bindFakeAccount(null);
    sync.queueOwnerId = null;
    sync.db = null;

    renderEditor(DATE);

    expect(field("energy")).toBe("unknown");
    expect(requests).toHaveLength(0);
  });
});
