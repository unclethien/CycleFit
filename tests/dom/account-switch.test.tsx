import "fake-indexeddb/auto";

import { useMutation, useQuery } from "@tanstack/react-query";
import {
  act,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Providers } from "@/app/providers";
import {
  ACCOUNT_CHANNEL_NAME,
  useAccountSession,
} from "@/features/auth/account-provider";
import { LoginForm } from "@/features/auth/login-form";
import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { PreferencesScreen } from "@/features/settings/preferences-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { replaceDocumentLocation } from "@/lib/auth/document-navigation";
import { EXPECTED_OWNER_HEADER } from "@/lib/auth/expected-owner";
import { forgetOfflineDb, getOfflineDb } from "@/lib/offline/db";
import { enqueueOperation, listAllOps } from "@/lib/offline/queue";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import { fetchJson } from "@/lib/query/fetch-json";
import { inspirationKeys, statsKeys } from "@/lib/query/keys";
import { completeSet } from "../fixtures/offline-operations";

/**
 * One browser, two people, the whole app stack: the real root providers, the
 * real request transport, the real sync engine over IndexedDB and the real
 * settings screen, with only the server and the document navigation stood in
 * for.
 *
 * jsdom cannot load a document, so a document replacement is observed through
 * `replaceDocumentLocation` and then performed by hand: the old tree is
 * unmounted and the next one rendered at the address it was replaced with.
 * Module state is deliberately NOT reset between those documents — a real
 * reload would wipe it, so anything that still leaks across here is a leak the
 * fence would otherwise be hiding.
 *
 * What is being proved, three ways (a sign-out and sign-in in this tab, a
 * reauthentication that turns out to be somebody else, and a sign-in in a
 * second tab):
 * - nothing of A's — data, name or preferences — is on screen once A starts to
 *   leave, including answers A was still waiting for when it did, one of which
 *   ignores cancellation and lands anyway;
 * - B's screens show neither A's values nor defaults while B's own answers are
 *   held, and B's writes carry B's settings;
 * - A's queued rows are byte-for-byte what they were, never delivered under
 *   B's session and absent from B's queue — and they go out when A comes back.
 */

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));
const nav = vi.hoisted(() => ({ pathname: "/settings" }));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/auth/document-navigation", () => ({
  replaceDocumentLocation: vi.fn(),
}));

const replaced = vi.mocked(replaceDocumentLocation);

type Person = {
  id: string;
  username: string;
  displayName: string;
  goal: string;
  unitSystem: "imperial" | "metric";
};

const ANN: Person = {
  id: "01936b3c-0000-7000-8000-00000000a001",
  username: "ann",
  displayName: "Ann Archer",
  goal: "Ann wants a 200 kg deadlift",
  unitSystem: "imperial",
};

const BOB: Person = {
  id: "01936b3c-0000-7000-8000-00000000b001",
  username: "bob",
  displayName: "Bob Baker",
  goal: "Bob wants to run a 5k",
  unitSystem: "metric",
};

const PEOPLE = [ANN, BOB];

function personById(id: string | null): Person | null {
  return PEOPLE.find((person) => person.id === id) ?? null;
}

/* ------------------------------------------------------------------------ */
/* The server                                                                */
/* ------------------------------------------------------------------------ */

type Write = {
  session: string | null;
  expectedOwner: string | null;
  url: string;
  body: unknown;
};

type Delivery = {
  session: string | null;
  queueOwner: string | null;
  operationId: string;
};

type Held = { key: string; release: () => void };

/**
 * The deployment as the browser sees it: one session cookie, the companion
 * cookie it repairs, and per-account answers. A request's answer is decided
 * when it arrives, for whoever the session is then — which is exactly how a
 * late answer about A can reach a document that has moved on.
 */
const server = {
  session: null as string | null,
  /** `401` parks the queue as a lapsed session does; `200` delivers it. */
  opsStatus: 401,
  holds: new Set<string>(),
  held: [] as Held[],
  writes: [] as Write[],
  deliveries: [] as Delivery[],
};

function setCompanionCookie(id: string | null): void {
  document.cookie =
    id === null ? "cyclefit_user=; max-age=0; path=/" : `cyclefit_user=${id}; path=/`;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function preferencesOf(person: Person) {
  return {
    preferences: {
      unitSystem: person.unitSystem,
      effortScale: "rir",
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      equipmentSlugs: ["dumbbell"],
      theme: "dark",
      accent: "lime",
      primaryGoal: person.goal,
      trainingExperience: "intermediate",
      timezone: "America/Chicago",
    },
    equipment: [
      { id: "e1", name: "Barbell", slug: "barbell", category: "commercial-gym" },
      { id: "e2", name: "Dumbbell", slug: "dumbbell", category: "commercial-gym" },
    ],
  };
}

function answer(
  url: string,
  method: string,
  headers: Headers,
  body: unknown,
): Response {
  const path = url.split("?")[0] ?? url;
  const signedIn = personById(server.session);

  if (path === "/api/auth/session") {
    // The route repairs the companion cookie in the same response.
    setCompanionCookie(signedIn?.id ?? null);
    return json({
      user:
        signedIn === null
          ? null
          : {
              id: signedIn.id,
              username: signedIn.username,
              displayName: signedIn.displayName,
              isAdmin: false,
            },
    });
  }

  if (path === "/api/auth/logout") {
    server.session = null;
    setCompanionCookie(null);
    return json({ ok: true });
  }

  if (path === "/api/auth/password/login") {
    const person = PEOPLE.find(
      (candidate) =>
        typeof body === "object" &&
        body !== null &&
        "username" in body &&
        candidate.username === body.username,
    );
    if (person === undefined) {
      return json({ error: { code: "unauthorized", message: "Sign-in failed." } }, 401);
    }
    server.session = person.id;
    setCompanionCookie(person.id);
    return json({ ok: true });
  }

  if (path === "/api/workouts/ops") {
    const queueOwner = headers.get(QUEUE_OWNER_HEADER);
    const operationId =
      typeof body === "object" && body !== null && "operationId" in body
        ? String(body.operationId)
        : "";
    if (server.opsStatus !== 200 || queueOwner !== server.session) {
      return json({ error: { code: "unauthorized", message: "Sign in again." } }, 401);
    }
    server.deliveries.push({ session: server.session, queueOwner, operationId });
    return json({ ok: true });
  }

  if (path === "/api/workouts/snapshot") {
    return json({ activeSession: null, todayPlan: null, exerciseNames: [] });
  }

  // Everything below is private, and checks the expected owner as the real
  // routes do.
  if (signedIn === null) {
    return json({ error: { code: "unauthorized", message: "Sign in." } }, 401);
  }
  const expectedOwner = headers.get(EXPECTED_OWNER_HEADER);
  if (expectedOwner !== null && expectedOwner !== signedIn.id) {
    return json(
      {
        error: {
          code: "forbidden",
          message: "Signed in as someone else.",
          details: { reason: "account_mismatch" },
        },
      },
      403,
    );
  }

  if (path === "/api/settings/preferences" && method === "GET") {
    return json(preferencesOf(signedIn));
  }
  if (path === "/api/settings/preferences" && method === "PUT") {
    return json({ preferences: body });
  }
  if (path === "/api/stats/heatmap") {
    return json({ label: `${signedIn.displayName}'s heatmap` });
  }
  if (path === "/api/inspiration") {
    return json({ items: [{ title: `${signedIn.displayName}'s saved idea` }] });
  }

  return json({ error: { code: "not_found", message: `No route ${path}` } }, 404);
}

function installServer(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body: unknown =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const path = url.split("?")[0] ?? url;

      if (method !== "GET") {
        server.writes.push({
          session: server.session,
          expectedOwner: headers.get(EXPECTED_OWNER_HEADER),
          url,
          body,
        });
      }

      const key = `${server.session ?? "nobody"}:${method}:${path}`;
      if (!server.holds.has(key)) {
        return Promise.resolve(answer(url, method, headers, body));
      }

      // Decided now, for the session as it is now; delivered on release.
      const response = answer(url, method, headers, body);
      return new Promise<Response>((resolve, reject) => {
        server.held.push({ key, release: () => resolve(response) });
        // A read honours its abort signal; a write — like the mutation below —
        // has none, and lands whenever the server gets round to it.
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      });
    }),
  );
}

function hold(person: Person | null, method: string, path: string): void {
  server.holds.add(`${person?.id ?? "nobody"}:${method}:${path}`);
}

async function releaseHeld(person: Person | null): Promise<void> {
  const prefix = `${person?.id ?? "nobody"}:`;
  const due = server.held.filter((held) => held.key.startsWith(prefix));
  server.held = server.held.filter((held) => !held.key.startsWith(prefix));
  for (const key of [...server.holds])
    if (key.startsWith(prefix)) server.holds.delete(key);
  await act(async () => {
    for (const held of due) held.release();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/* ------------------------------------------------------------------------ */
/* The documents                                                             */
/* ------------------------------------------------------------------------ */

function StatsCard() {
  const heatmap = useQuery({
    queryKey: statsKeys.heatmap(12),
    queryFn: ({ signal }) =>
      fetchJson<{ label: string }>("/api/stats/heatmap?weeks=12", { signal }),
  });
  return (
    <section>
      <p data-testid="stats">{heatmap.data?.label ?? "Loading stats…"}</p>
      <button
        type="button"
        data-testid="refresh-stats"
        onClick={() => void heatmap.refetch()}
      >
        Refresh
      </button>
    </section>
  );
}

function InspirationCard() {
  const inbox = useQuery({
    queryKey: inspirationKeys.list(),
    queryFn: ({ signal }) =>
      fetchJson<{ items: { title: string }[] }>("/api/inspiration", { signal }),
  });
  return (
    <p data-testid="inspiration">{inbox.data?.items[0]?.title ?? "Loading ideas…"}</p>
  );
}

/** The name the header shows, from the server's own answer. */
function AccountName() {
  const session = useAccountSession();
  return <p data-testid="account-name-header">{session?.user?.displayName ?? ""}</p>;
}

/** A write started from a screen: the unit preference, sent as it was read. */
function QuickUnitSave({ goal }: { goal: string }) {
  const save = useMutation({
    mutationFn: () =>
      fetchJson("/api/settings/preferences", {
        method: "PUT",
        body: JSON.stringify({ primaryGoal: goal }),
      }),
  });
  return (
    <button type="button" data-testid="quick-save" onClick={() => save.mutate()}>
      {save.isSuccess ? "Saved" : "Save goal"}
    </button>
  );
}

/**
 * An `(app)` document at `/settings`, rendered for `person` the way the server
 * renders it: the page's props are theirs.
 */
function SettingsDocument({ person }: { person: Person }) {
  return (
    <Providers>
      <AppSyncProvider>
        <AccountName />
        <PreferencesScreen
          displayName={person.displayName}
          version="0.1.0"
          notice={null}
          signIn={{ hasPassword: true, passkeys: 0 }}
        />
        <StatsCard />
        <InspirationCard />
        <QuickUnitSave goal={person.goal} />
        <Sheets />
      </AppSyncProvider>
    </Providers>
  );
}

function LoginDocument() {
  return (
    <Providers>
      <LoginForm />
    </Providers>
  );
}

let view: RenderResult | null = null;

/** Loads a document at `pathname`: the old one is gone, the new one renders. */
function openDocument(pathname: string, ui: ReactNode): void {
  view?.unmount();
  replaced.mockClear();
  nav.pathname = pathname;
  view = render(ui);
}

/** The destination of the one document replacement this document asked for. */
async function replacement(): Promise<string> {
  await waitFor(() => expect(replaced).toHaveBeenCalledTimes(1));
  return replaced.mock.calls[0]![0];
}

async function signInAs(person: Person): Promise<string> {
  const user = userEvent.setup();
  openDocument("/login", <LoginDocument />);
  await user.type(await screen.findByTestId("username-input"), person.username);
  await user.type(screen.getByTestId("password-input"), "correct horse battery");
  await user.click(screen.getByTestId("signin-button"));
  return replacement();
}

/** Everything of `person` a screen could show, none of which may be on screen. */
function shows(person: Person): string[] {
  const text = document.body.textContent ?? "";
  const inputs = [...document.querySelectorAll("input, textarea")].map(
    (field) => (field as HTMLInputElement).value,
  );
  return [person.displayName, person.goal, `${person.displayName}'s`]
    .filter((needle) => text.includes(needle) || inputs.some((v) => v.includes(needle)))
    .map((needle) => needle);
}

/* ------------------------------------------------------------------------ */
/* The queue                                                                 */
/* ------------------------------------------------------------------------ */

let queuedOperationId: string;

async function queueForAnn(): Promise<void> {
  const operation = completeSet();
  queuedOperationId = operation.operationId;
  await enqueueOperation(getOfflineDb(ANN.id), {
    operation,
    queueGroup: "session-1",
  });
}

/** The rows exactly as stored, from a fresh handle. */
async function rowsOf(person: Person): Promise<string> {
  forgetOfflineDb();
  return JSON.stringify(await listAllOps(getOfflineDb(person.id)));
}

/** Ann's settings screen with her data warm, her queue parked. */
async function openAnnsSettings(): Promise<void> {
  openDocument("/settings", <SettingsDocument person={ANN} />);
  expect(await screen.findByDisplayValue(ANN.goal)).toBeTruthy();
  await waitFor(() => {
    expect(screen.getByTestId("stats").textContent).toBe("Ann Archer's heatmap");
    expect(screen.getByTestId("inspiration").textContent).toBe(
      "Ann Archer's saved idea",
    );
    expect(screen.getByTestId("account-name-header").textContent).toBe(ANN.displayName);
  });
  // The engine tried once and parked: the session will not take the queue.
  await screen.findByTestId("reauthentication-prompt");
}

/** One of Ann's reads and one of her writes, both still out when she leaves. */
async function leaveWorkOutstanding(): Promise<void> {
  const user = userEvent.setup();
  hold(ANN, "GET", "/api/stats/heatmap");
  hold(ANN, "PUT", "/api/settings/preferences");
  await user.click(screen.getByTestId("refresh-stats"));
  await user.click(screen.getByTestId("quick-save"));
  await waitFor(() => expect(server.held).toHaveLength(2));
}

/** Bob's settings document, with his own answers held until released. */
async function openBobsSettingsHeld(): Promise<void> {
  hold(BOB, "GET", "/api/settings/preferences");
  hold(BOB, "GET", "/api/stats/heatmap");
  hold(BOB, "GET", "/api/inspiration");
  openDocument("/settings", <SettingsDocument person={BOB} />);
  await waitFor(() =>
    expect(server.held.filter((held) => held.key.startsWith(BOB.id))).toHaveLength(3),
  );
}

async function expectBobsDocumentIsBobs(): Promise<void> {
  // Held: nothing of Ann's, and no form seeded from defaults either — a form
  // that rendered before Bob's answer would save someone's defaults as his.
  expect(shows(ANN)).toEqual([]);
  expect(screen.queryByTestId("preferences-form")).toBeNull();
  expect(screen.getByTestId("stats").textContent).toBe("Loading stats…");
  expect(screen.getByTestId("inspiration").textContent).toBe("Loading ideas…");

  await releaseHeld(BOB);

  expect(await screen.findByDisplayValue(BOB.goal)).toBeTruthy();
  await waitFor(() => {
    expect(screen.getByTestId("stats").textContent).toBe("Bob Baker's heatmap");
    expect(screen.getByTestId("inspiration").textContent).toBe(
      "Bob Baker's saved idea",
    );
  });
  expect(shows(ANN)).toEqual([]);

  // Bob's save carries Bob's settings, for Bob.
  const user = userEvent.setup();
  const before = server.writes.length;
  await user.click(screen.getByTestId("save-preferences"));
  await waitFor(() =>
    expect(
      server.writes
        .slice(before)
        .some((write) => write.url === "/api/settings/preferences"),
    ).toBe(true),
  );
  const bobsWrites = server.writes.filter((write) => write.session === BOB.id);
  expect(bobsWrites.length).toBeGreaterThan(0);
  for (const write of bobsWrites) {
    expect(JSON.stringify(write.body)).not.toContain(ANN.goal);
    expect(write.expectedOwner).toBe(BOB.id);
  }
}

async function expectAnnsQueueUntouched(rowsBefore: string): Promise<void> {
  expect(await rowsOf(ANN)).toBe(rowsBefore);
  expect(await rowsOf(BOB)).toBe("[]");
  expect(server.deliveries).toEqual([]);
}

async function expectAnnsQueueResumes(): Promise<void> {
  server.opsStatus = 200;
  const destination = await signInAs(ANN);
  expect(destination).toBe("/today");

  openDocument("/settings", <SettingsDocument person={ANN} />);
  await waitFor(() =>
    expect(server.deliveries).toEqual([
      { session: ANN.id, queueOwner: ANN.id, operationId: queuedOperationId },
    ]),
  );
  await waitFor(async () => expect(await rowsOf(ANN)).toBe("[]"));
}

beforeEach(async () => {
  server.session = ANN.id;
  server.opsStatus = 401;
  server.holds.clear();
  server.held = [];
  server.writes = [];
  server.deliveries = [];
  setCompanionCookie(ANN.id);
  sessionStorage.clear();
  localStorage.clear();
  installServer();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  await queueForAnn();
});

afterEach(async () => {
  view?.unmount();
  view = null;
  resetSyncEngine();
  resetUi();
  setCompanionCookie(null);
  forgetOfflineDb();
  await Promise.all(
    PEOPLE.map(
      (person) =>
        new Promise<void>((resolve) => {
          const request = indexedDB.deleteDatabase(getOfflineDb(person.id).name);
          forgetOfflineDb();
          request.onsuccess = () => resolve();
          request.onerror = () => resolve();
        }),
    ),
  );
  vi.unstubAllGlobals();
});

describe("one browser, another account", () => {
  it("signs out and in again in this tab without anything of A reaching B", async () => {
    await openAnnsSettings();
    const rowsBefore = await rowsOf(ANN);
    await leaveWorkOutstanding();

    const user = userEvent.setup();
    await user.click(screen.getByTestId("sign-out"));
    await user.click(await screen.findByTestId("sign-out-sheet-confirm"));

    // A fresh login document, and nothing of Ann's on the way to it.
    expect(await replacement()).toBe("/login");
    expect(shows(ANN)).toEqual([]);

    // Her late answers land now, the write despite any cancellation.
    await releaseHeld(ANN);
    expect(shows(ANN)).toEqual([]);

    expect(await signInAs(BOB)).toBe("/today");
    await openBobsSettingsHeld();
    await expectBobsDocumentIsBobs();
    await expectAnnsQueueUntouched(rowsBefore);

    await expectAnnsQueueResumes();
  });

  it("replaces the document when reauthenticating turns out to be someone else", async () => {
    await openAnnsSettings();
    const rowsBefore = await rowsOf(ANN);
    await leaveWorkOutstanding();

    // Bob signs in through Ann's "sign in to sync" prompt.
    const user = userEvent.setup();
    await user.type(screen.getByTestId("reauth-username-input"), BOB.username);
    await user.type(
      screen.getByTestId("reauth-password-input"),
      "correct horse battery",
    );
    await user.click(screen.getByTestId("reauthenticate-password"));

    // A departure: blocked at once, then a fresh document for whoever is here.
    await replacement();
    expect(shows(ANN)).toEqual([]);
    expect(screen.queryByTestId("reauthentication-prompt")).toBeNull();

    await releaseHeld(ANN);
    expect(shows(ANN)).toEqual([]);

    await openBobsSettingsHeld();
    await expectBobsDocumentIsBobs();
    await expectAnnsQueueUntouched(rowsBefore);

    await expectAnnsQueueResumes();
  });

  it("follows a sign-in in another tab", async () => {
    await openAnnsSettings();
    const rowsBefore = await rowsOf(ANN);
    await leaveWorkOutstanding();

    // The other tab signs Bob in and says so on the shared channel.
    server.session = BOB.id;
    setCompanionCookie(BOB.id);
    const otherTab = new BroadcastChannel(ACCOUNT_CHANNEL_NAME);
    otherTab.postMessage({ type: "account-changed" });
    otherTab.close();

    await replacement();
    expect(shows(ANN)).toEqual([]);

    await releaseHeld(ANN);
    expect(shows(ANN)).toEqual([]);

    await openBobsSettingsHeld();
    await expectBobsDocumentIsBobs();
    await expectAnnsQueueUntouched(rowsBefore);

    await expectAnnsQueueResumes();
  });
});
