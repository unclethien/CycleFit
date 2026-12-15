import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

import { CoachHost } from "@/features/coach/coach-host";
import { resetCoachPanel } from "@/features/coach/coach-panel-store";
import { CoachScreen } from "@/features/coach/coach-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { accountWrapper } from "../fixtures/account-provider";

/**
 * The coach conversation, reached the way `/coach` reaches it: the route hands
 * the host what the server verified, and the host presents the one conversation
 * as the whole screen. What is worth pinning: the screen says which failure
 * happened rather than "something went wrong", a failed turn leaves the typed
 * message where the user can send it again, a reply still being generated can
 * be stopped, deleting the conversation is confirmed first, and a deployment
 * with no model — or a device with no connection — says so instead of offering
 * a box that cannot work.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
// The conversation is a lazily loaded chunk in the app; here it is already
// loaded, because these cases are about what it does, not how it arrives.
vi.mock("next/dynamic", async () =>
  (await import("../fixtures/eager-dynamic")).eagerCoachConversation(),
);

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/coach",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

type QueueState = {
  initialized: boolean;
  status: string;
  pendingCount: number;
  reauthRequired: boolean;
  reachable: boolean;
};
const sync = vi.hoisted(() => ({
  db: null,
  queueOwnerId: "coach-owner" as string | null,
  state: {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  } as QueueState,
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(async () => sync.state),
    triggerDrain: vi.fn(async () => {}),
    getState: () => sync.state,
  },
}));
vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

const THREAD = "01936b3c-0000-7000-8000-00000000a001";
const USER_MESSAGE = "01936b3c-0000-7000-8000-00000000a002";
const REPLY = "01936b3c-0000-7000-8000-00000000a003";
const REQUEST = "01936b3c-0000-7000-8000-00000000a004";
const AT = "2026-09-07T10:00:00.000Z";

const thread = () => ({
  id: THREAD,
  cycleId: null,
  createdAt: AT,
  updatedAt: AT,
});

const question = (text: string) => ({
  id: USER_MESSAGE,
  threadId: THREAD,
  requestId: REQUEST,
  role: "user" as const,
  text,
  status: "completed" as const,
  deadlineAt: null,
  aiRunId: null,
  proposalId: null,
  createdAt: AT,
  completedAt: AT,
});

const reply = (
  text: string,
  status: "completed" | "pending" | "cancelled" = "completed",
) => ({
  id: REPLY,
  threadId: THREAD,
  requestId: REQUEST,
  role: "assistant" as const,
  text,
  status,
  deadlineAt: status === "pending" ? "2026-09-07T10:00:45.000Z" : null,
  aiRunId: null,
  proposalId: null,
  createdAt: AT,
  completedAt: status === "completed" ? AT : null,
});

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubNetwork(
  handler: (
    url: string,
    method: string,
    init?: RequestInit,
  ) => Response | Promise<Response>,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null,
      });
      return Promise.resolve(handler(url, method, init));
    }),
  );
}

/** No threads yet, one reply waiting, and the thread read that follows it. */
function stubOneTurn(replyText: string, messages?: () => unknown[]) {
  stubNetwork((url, method) => {
    if (url === "/api/coach/threads" && method === "GET") return json({ threads: [] });
    if (url === "/api/coach/threads" && method === "POST")
      return json({ thread: thread() }, 201);
    if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
      return json({ replayed: false, message: reply(replyText), proposal: null });
    if (url === `/api/coach/threads/${THREAD}` && method === "GET")
      return json({
        thread: thread(),
        messages: messages?.() ?? [question("What now?"), reply(replyText)],
      });
    throw new Error(`unexpected ${method} ${url}`);
  });
}

const USER = "01936b3c-0000-7000-8000-00000000c001";

function renderScreen({ aiEnabled = true } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      {/* The route bridge and the host, in the order the layout mounts them. */}
      <CoachScreen userId={USER} coachName="Kai" aiEnabled={aiEnabled} />
      <Sheets />
      <CoachHost />
    </QueryClientProvider>,
    { wrapper: accountWrapper(USER) },
  );
  return userEvent.setup();
}

let measured: MockInstance<HTMLElement["getBoundingClientRect"]> | null = null;
afterEach(() => {
  measured?.mockRestore();
  measured = null;
});

/** Where the newest question sits in the fake transcript's content. */
const QUESTION_AT = 900;

/**
 * jsdom lays nothing out, so the transcript is given a geometry: 2000px of
 * content in a 400px pane, with the newest question 900px down it. Scrolling
 * moves the question up the pane as a browser would.
 */
function fakeTranscriptLayout(): { scroller: HTMLElement } {
  const scroller = screen.getByTestId("coach-transcript");
  let top = 0;
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, get: () => 2000 },
    clientHeight: { configurable: true, get: () => 400 },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(1600, value));
      },
    },
  });
  const measure = HTMLElement.prototype.getBoundingClientRect;
  measured = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  measured.mockImplementation(function (this: HTMLElement) {
    if (this === scroller) return new DOMRect(0, 0, 400, 400);
    if (this.dataset.author === "you")
      return new DOMRect(0, QUESTION_AT - top, 400, 60);
    return measure.call(this);
  });
  return { scroller };
}

const input = () => screen.getByTestId("coach-input") as HTMLTextAreaElement;
const send = () => screen.getByTestId("coach-send") as HTMLButtonElement;

beforeEach(() => {
  calls = [];
  resetCoachPanel();
  resetUi();
  router.refresh.mockClear();
  sync.state = {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  };
});

describe("CoachScreen", () => {
  it("says it is an AI, and that it cannot change the plan itself", () => {
    stubOneTurn("Squats first.");
    renderScreen();
    const disclosure = screen.getByTestId("coach-disclosure").textContent ?? "";
    expect(disclosure).toContain("Kai is an AI");
    expect(disclosure).toContain("cannot change your plan");
  });

  it("says who else reads the conversation before the first question", async () => {
    stubOneTurn("Squats first.");
    renderScreen();

    const empty = (await screen.findByTestId("coach-empty")).textContent ?? "";
    // Private to the account, but not to the app: every turn goes to the AI
    // provider with the training context the coach is shown.
    expect(empty).toContain("private to your account on this server");
    expect(empty).toContain(
      "messages and training context are processed by this server’s AI provider",
    );
    expect(empty).not.toContain("Only you can see");
  });

  it("asks a question, shows the reply and only then clears the box", async () => {
    stubOneTurn("Squats first, then rows.");
    const user = renderScreen();

    await user.type(input(), "What now?");
    await user.click(send());

    expect((await screen.findByTestId("coach-reply")).textContent).toContain(
      "Squats first, then rows.",
    );
    await waitFor(() => {
      expect(input().value).toBe("");
    });
    const sent = calls.find((call) => call.url.endsWith("/messages"));
    expect(sent?.body?.text).toBe("What now?");
    // A request id per attempt, so a retried send replays rather than asks twice.
    expect(typeof sent?.body?.requestId).toBe("string");
  });

  it("keeps the typed message and offers a retry when the turn times out", async () => {
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({ thread: thread(), messages: [] });
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
        return json(
          {
            error: {
              code: "unavailable",
              message:
                "The coach took too long to answer. Send the message again to retry.",
              details: { reason: "timeout", messageId: REPLY },
            },
          },
          503,
        );
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Should I deadlift?");
    await user.click(send());

    expect((await screen.findByTestId("coach-failure")).textContent).toContain(
      "took too long",
    );
    expect(input().value).toBe("Should I deadlift?");
    expect(screen.getByTestId("coach-retry")).toBeTruthy();
  });

  it("reports a failed turn once, in the coach's own name", async () => {
    let failed = false;
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({
          thread: thread(),
          messages: failed
            ? [question("Should I deadlift?"), { ...reply(""), status: "failed" }]
            : [],
        });
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST") {
        failed = true;
        return json(
          {
            error: {
              code: "unavailable",
              message:
                "The coach could not answer this time. Send the message again to retry.",
              details: { reason: "failed", messageId: REPLY },
            },
          },
          503,
        );
      }
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Should I deadlift?");
    await user.click(send());

    expect((await screen.findByTestId("coach-failure")).textContent).toContain(
      "Kai could not answer this time.",
    );
    // Announced once, in the box's own words, by the status line alone.
    expect(screen.getByTestId("coach-status").textContent).toBe(
      "Kai could not answer this time. Send the message again to retry.",
    );
    expect(screen.getByTestId("coach-failure").getAttribute("role")).toBeNull();
    // The thread read after the failure holds the failed row; the box already
    // says so, so the thread does not say it a second time.
    await screen.findByTestId("coach-question");
    expect(screen.queryByTestId("coach-message-failed")).toBeNull();
  });

  describe("a turn that failed before one that worked", () => {
    const SECOND_REQUEST = "01936b3c-0000-7000-8000-00000000a014";

    /** A second turn, with the ids the first one does not use. */
    const secondTurn = (status: "completed" | "failed" | "timeout", text: string) => [
      {
        ...question(text),
        id: "01936b3c-0000-7000-8000-00000000a012",
        requestId: SECOND_REQUEST,
      },
      {
        ...reply(status === "completed" ? `Answer to ${text}` : ""),
        id: "01936b3c-0000-7000-8000-00000000a013",
        requestId: SECOND_REQUEST,
        status,
      },
    ];

    function stubThread(messages: unknown[]) {
      stubNetwork((url, method) => {
        if (url === "/api/coach/threads" && method === "GET")
          return json({ threads: [thread()] });
        if (url === `/api/coach/threads/${THREAD}` && method === "GET")
          return json({ thread: thread(), messages });
        throw new Error(`unexpected ${method} ${url}`);
      });
    }

    it("leaves the failed turn out of the thread once the retry was answered", async () => {
      stubThread([
        question("Should I deadlift?"),
        { ...reply(""), status: "timeout" },
        ...secondTurn("completed", "Should I deadlift today?"),
      ]);
      renderScreen();

      const questions = await screen.findAllByTestId("coach-question");
      expect(questions.map((row) => row.textContent)).toEqual([
        expect.stringContaining("Should I deadlift today?"),
      ]);
      expect((await screen.findByTestId("coach-reply")).textContent).toContain(
        "Answer to Should I deadlift today?",
      );
      expect(screen.queryByTestId("coach-message-timeout")).toBeNull();
    });

    it("still shows a failed turn that nothing answered afterwards", async () => {
      stubThread([
        question("What now?"),
        reply("Squats first."),
        ...secondTurn("failed", "And after that?"),
      ]);
      renderScreen();

      expect(await screen.findByTestId("coach-message-failed")).toBeTruthy();
      expect((await screen.findAllByTestId("coach-question")).length).toBe(2);
    });
  });

  it("offers Stop from the moment a message is sent, before the server names a reply", async () => {
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({ thread: thread(), messages: [] });
      // The send never answers and no pending reply is recorded yet.
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
        return new Promise<Response>(() => undefined);
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Long one?");
    await user.click(send());

    await waitFor(() =>
      expect(screen.getByTestId("coach-status").textContent).toBe(
        "Kai is working on an answer. You can stop waiting at any time.",
      ),
    );
    expect(screen.getByTestId("coach-stop")).toBeTruthy();
  });

  it("stops a request that has no server row yet, keeps the message, and cancels the row once it appears", async () => {
    let claimed = false;
    let cancelledRow = false;
    let sendSignal: AbortSignal | undefined;
    // The row the server claims belongs to the request the screen minted.
    let sentRequest = REQUEST;
    stubNetwork((url, method, init) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({
          thread: thread(),
          // The server claims the turn a moment after the request was given up on.
          messages: claimed
            ? [
                { ...question("Long one?"), requestId: sentRequest },
                { ...reply("", "pending"), requestId: sentRequest },
              ]
            : [],
        });
      if (url === `/api/coach/threads/${THREAD}/messages/${REPLY}/cancel`) {
        cancelledRow = true;
        return json({ message: reply("", "cancelled") });
      }
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST") {
        sendSignal = init?.signal ?? undefined;
        sentRequest = (JSON.parse(String(init?.body)) as { requestId: string })
          .requestId;
        return new Promise<Response>((_resolve, reject) => {
          const abort = () => {
            claimed = true;
            reject(new DOMException("aborted", "AbortError"));
          };
          // A real fetch refuses at once when the signal is already aborted.
          if (init?.signal?.aborted) abort();
          else init?.signal?.addEventListener("abort", abort);
        });
      }
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Long one?");
    await user.click(send());
    await user.click(await screen.findByTestId("coach-stop"));

    expect(sendSignal?.aborted).toBe(true);
    await waitFor(() => expect(cancelledRow).toBe(true));
    const failure = await screen.findByTestId("coach-failure");
    expect(failure.textContent).toContain("You stopped this reply");
    // Nothing the person typed is thrown away, and a stopped reply is not retried for them.
    expect(input().value).toBe("Long one?");
    expect(screen.queryByTestId("coach-retry")).toBeNull();
    await waitFor(() => expect(input().disabled).toBe(false));
  });

  it("frees the box and puts the cursor back as soon as Stop lands, however slowly the stopped turn is looked for", async () => {
    let hang = false;
    stubNetwork((url, method, init) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      // After the stop the server never answers a read, so a composer that
      // waited for the stopped turn to be dealt with would stay shut.
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return hang
          ? new Promise<Response>(() => undefined)
          : json({ thread: thread(), messages: [] });
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            hang = true;
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Long one?");
    await user.click(send());
    await user.click(await screen.findByTestId("coach-stop"));

    await waitFor(() => expect(input().disabled).toBe(false));
    expect((await screen.findByTestId("coach-failure")).textContent).toContain(
      "You stopped this reply",
    );
    expect(document.activeElement).toBe(input());
  });

  it("holds Send until the stopped turn is cancelled, and lets the text be edited meanwhile", async () => {
    let claimed = false;
    let releaseCancel!: () => void;
    let sentRequest = REQUEST;
    stubNetwork((url, method, init) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({
          thread: thread(),
          messages: claimed
            ? [
                { ...question("Long one?"), requestId: sentRequest },
                { ...reply("", "pending"), requestId: sentRequest },
              ]
            : [],
        });
      if (url === `/api/coach/threads/${THREAD}/messages/${REPLY}/cancel`)
        return new Promise<Response>((resolve) => {
          releaseCancel = () => resolve(json({ message: reply("", "cancelled") }));
        });
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST") {
        sentRequest = (JSON.parse(String(init?.body)) as { requestId: string })
          .requestId;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            claimed = true;
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      }
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Long one?");
    await user.click(send());
    await user.click(await screen.findByTestId("coach-stop"));
    await screen.findByTestId("coach-failure");
    // The row has been found and its cancel is still on the wire.
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith("/cancel"))).toBe(true),
    );

    // The server holds one turn per conversation: a send now would be refused.
    expect(send().disabled).toBe(true);
    expect(input().disabled).toBe(false);
    await user.type(input(), " Shorter?");
    expect(input().value).toBe("Long one? Shorter?");
    expect(send().disabled).toBe(true);
    await user.click(send());
    expect(
      calls.filter((call) => call.method === "POST" && call.url.endsWith("/messages")),
    ).toHaveLength(1);

    act(() => releaseCancel());
    await waitFor(() => expect(send().disabled).toBe(false));
  });

  it("keeps Stop on screen but disabled while it is taking hold", async () => {
    let release!: () => void;
    stubNetwork((url, method, init) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({ thread: thread(), messages: [] });
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
        return new Promise<Response>((_resolve, reject) => {
          // The abort is acknowledged only when the test lets it be.
          release = () => reject(new DOMException("aborted", "AbortError"));
          init?.signal?.addEventListener("abort", () => undefined);
        });
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Long one?");
    await user.click(send());
    await user.click(await screen.findByTestId("coach-stop"));

    const stop = screen.getByTestId("coach-stop") as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
    expect(screen.getByTestId("coach-status").textContent).toContain("Stopping");

    act(() => release());
    await waitFor(() => expect(input().disabled).toBe(false));
  });

  it("asks nothing of the coach when Stop lands while the thread is still being made", async () => {
    let created!: (response: Response) => void;
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [] });
      if (url === "/api/coach/threads" && method === "POST")
        return new Promise<Response>((resolve) => {
          created = resolve;
        });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({ thread: thread(), messages: [] });
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Long one?");
    await user.click(send());
    await user.click(await screen.findByTestId("coach-stop"));
    created(json({ thread: thread() }, 201));

    expect((await screen.findByTestId("coach-failure")).textContent).toContain(
      "You stopped this reply",
    );
    expect(calls.some((call) => call.url.endsWith("/messages"))).toBe(false);
    expect(input().value).toBe("Long one?");
  });

  it("says the conversation list failed to load, offers Retry, and starts no second thread meanwhile", async () => {
    let listFails = true;
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return listFails
          ? json({ error: { code: "internal", message: "down" } }, 500)
          : json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({ thread: thread(), messages: [question("What now?")] });
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    const failure = await screen.findByTestId("coach-load-failure");
    expect(failure.getAttribute("role")).toBe("alert");
    expect(failure.textContent).toContain("could not be loaded");
    expect(screen.queryByTestId("coach-empty")).toBeNull();

    // With the list unread there is no way to know a conversation exists, so a
    // send must not create one beside it.
    await user.type(input(), "Hello");
    expect((send() as HTMLButtonElement).disabled).toBe(true);
    expect(
      calls.some((call) => call.url === "/api/coach/threads" && call.method === "POST"),
    ).toBe(false);

    listFails = false;
    await user.click(screen.getByTestId("coach-load-retry"));
    expect((await screen.findAllByTestId("coach-question")).length).toBe(1);
    expect(screen.queryByTestId("coach-load-failure")).toBeNull();
    await waitFor(() => expect((send() as HTMLButtonElement).disabled).toBe(false));
  });

  it("says the conversation could not be read, and retries the read", async () => {
    let readFails = true;
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return readFails
          ? json({ error: { code: "internal", message: "down" } }, 500)
          : json({ thread: thread(), messages: [question("What now?")] });
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    expect((await screen.findByTestId("coach-load-failure")).textContent).toContain(
      "could not be read",
    );
    expect(screen.queryByTestId("coach-empty")).toBeNull();

    readFails = false;
    await user.click(screen.getByTestId("coach-load-retry"));
    expect((await screen.findAllByTestId("coach-question")).length).toBe(1);
    expect(screen.queryByTestId("coach-load-failure")).toBeNull();
  });

  it("does not offer a retry for a deployment with no coach behind it", async () => {
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({ thread: thread(), messages: [] });
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
        return json(
          {
            error: {
              code: "unavailable",
              message:
                "The coach is not available on this deployment. Plan controls still work.",
              details: { reason: "ai_disabled", messageId: null },
            },
          },
          503,
        );
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Hello?");
    await user.click(send());

    expect((await screen.findByTestId("coach-failure")).textContent).toContain(
      "not available on this deployment",
    );
    expect(screen.queryByTestId("coach-retry")).toBeNull();
  });

  it("stops a reply that is still being generated", async () => {
    let cancelled = false;
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({
          thread: thread(),
          messages: [
            question("Long one?"),
            reply("", cancelled ? "cancelled" : "pending"),
          ],
        });
      if (url === `/api/coach/threads/${THREAD}/messages/${REPLY}/cancel`) {
        cancelled = true;
        return json({ message: reply("", "cancelled") });
      }
      // The send never answers: that is what makes Stop the only way out.
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
        return new Promise<Response>(() => undefined);
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    await user.type(input(), "Long one?");
    await user.click(send());

    const stop = await screen.findByTestId("coach-stop");
    await user.click(stop);

    expect(
      (await screen.findByTestId("coach-message-cancelled")).textContent,
    ).toContain("You stopped this reply.");
  });

  it("deletes the conversation from the header's menu, after a confirmation that says what deletion keeps", async () => {
    let deleted = false;
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: deleted ? [] : [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({ thread: thread(), messages: [question("What now?")] });
      if (url === `/api/coach/threads/${THREAD}` && method === "DELETE") {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();

    // Out of the composer: nothing destructive sits beside Ask.
    await screen.findByTestId("coach-question");
    expect(
      screen.getByTestId("coach-footer").querySelector('[data-testid="coach-delete"]'),
    ).toBeNull();
    const menu = screen.getByTestId("coach-menu");
    expect(menu.closest("header")).not.toBeNull();

    await user.click(menu);
    await user.click(await screen.findByTestId("coach-delete"));
    expect(screen.getByTestId("coach-delete-confirm").textContent).toContain(
      "stay exactly as they are",
    );
    // Nothing has been asked of the server yet.
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    await user.click(screen.getByTestId("coach-delete-confirm-confirm"));
    await waitFor(() => {
      expect(calls.some((call) => call.method === "DELETE")).toBe(true);
    });
    await waitFor(() => {
      expect(screen.getByTestId("coach-empty")).toBeTruthy();
    });
    // The menu went with the conversation; focus waits in the box for the next.
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  it("puts a question starter in the box rather than sending it", async () => {
    stubOneTurn("Squats first.");
    const user = renderScreen();

    const starters = await screen.findByTestId("coach-starters");
    await user.click(starters.querySelectorAll("button")[0]!);

    expect(input().value.length).toBeGreaterThan(0);
    expect(calls.some((call) => call.url.endsWith("/messages"))).toBe(false);
  });

  it("scrolls the transcript and keeps the composer in a footer beneath it", async () => {
    stubOneTurn("Squats first.");
    renderScreen();

    const scroll = document.querySelector('[data-testid="coach-transcript"]');
    expect(scroll).not.toBeNull();
    expect(scroll!.contains(screen.getByTestId("coach-disclosure"))).toBe(true);
    expect(scroll!.contains(await screen.findByTestId("coach-starters"))).toBe(true);

    // Whatever the route's height, the box and its Ask button are outside the
    // box that scrolls.
    expect(input().closest('[data-testid="coach-footer"]')).not.toBeNull();
    expect(send().closest('[data-testid="coach-footer"]')).not.toBeNull();
    expect(scroll!.contains(input())).toBe(false);
  });

  it("puts the newest question at the top of the transcript when the reply lands", async () => {
    stubOneTurn("Squats first, then rows.");
    const user = renderScreen();
    const layout = fakeTranscriptLayout();

    await user.type(input(), "What now?");
    await user.click(send());
    await screen.findByTestId("coach-reply");

    // The question sits 12px under the top edge, the reply reading on below it.
    await waitFor(() => {
      expect(layout.scroller.scrollTop).toBe(QUESTION_AT - 12);
    });
  });

  it("leaves someone who scrolled up to read where they are", async () => {
    let answer: (response: Response) => void = () => undefined;
    let answered = false;
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({
          thread: thread(),
          messages: answered
            ? [question("Long one?"), reply("Here is a long answer.")]
            : [question("Long one?"), reply("", "pending")],
        });
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      throw new Error(`unexpected ${method} ${url}`);
    });
    const user = renderScreen();
    const layout = fakeTranscriptLayout();

    await user.type(input(), "Long one?");
    await user.click(send());
    await screen.findByTestId("coach-stop");
    await waitFor(() => {
      expect(layout.scroller.scrollTop).toBe(QUESTION_AT - 12);
    });

    // Scrolled up to reread something older while the reply is on its way.
    layout.scroller.scrollTop = 100;
    fireEvent.scroll(layout.scroller);

    answered = true;
    answer(
      json({
        replayed: false,
        message: reply("Here is a long answer."),
        proposal: null,
      }),
    );
    await screen.findByTestId("coach-reply");
    await waitFor(() => {
      expect(input().value).toBe("");
    });
    expect(layout.scroller.scrollTop).toBe(100);
  });

  it("is honest and closed when the coach is switched off on this server", () => {
    stubNetwork(() => json({ threads: [] }));
    renderScreen({ aiEnabled: false });

    expect(screen.getByTestId("coach-unavailable").textContent).toContain(
      "is switched off on this server",
    );
    expect(input().disabled).toBe(true);
    expect(send().disabled).toBe(true);
    // Nothing is asked of an endpoint that has no model behind it.
    expect(calls).toEqual([]);
  });

  it("is honest and closed offline, without touching workout logging", async () => {
    sync.state = {
      initialized: true,
      status: "offline",
      pendingCount: 0,
      reauthRequired: false,
      reachable: false,
    };
    stubOneTurn("Squats first.");
    renderScreen();

    expect((await screen.findByTestId("coach-offline")).textContent).toContain(
      "workouts still log offline",
    );
    expect(input().disabled).toBe(true);
  });
});

describe("CoachScreen without a connection", () => {
  afterEach(() => {
    onlineManager.setOnline(true);
  });

  it("does not claim to be loading a conversation that cannot be fetched until the connection is back", async () => {
    // The query client pauses a fetch it cannot make; that is not loading.
    onlineManager.setOnline(false);
    sync.state = {
      initialized: true,
      status: "offline",
      pendingCount: 0,
      reauthRequired: false,
      reachable: false,
    };
    stubOneTurn("Squats first.");
    renderScreen();

    expect(await screen.findByTestId("coach-offline")).toBeTruthy();
    expect(screen.queryByText("Loading your conversation…")).toBeNull();
    expect(screen.getByTestId("coach-status").textContent).toContain("Offline");
    // Nothing was asked of the network, and the box stays shut.
    expect(calls).toEqual([]);
    expect(input().disabled).toBe(true);
  });

  it("does not say nothing was asked when the conversation has only not been fetched yet", async () => {
    // The list arrives, then the connection goes before the thread is read.
    let listed = false;
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET") {
        if (!listed) onlineManager.setOnline(false);
        listed = true;
        return json({ threads: [thread()] });
      }
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({
          thread: thread(),
          messages: [question("What now?"), reply("Squats first.")],
        });
      throw new Error(`unexpected ${method} ${url}`);
    });
    renderScreen();

    await waitFor(() =>
      expect(calls.some((call) => call.url === "/api/coach/threads")).toBe(true),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByTestId("coach-empty")).toBeNull();
    expect(screen.queryByText("Loading your conversation…")).toBeNull();

    act(() => onlineManager.setOnline(true));
    expect(await screen.findByTestId("coach-reply")).toBeTruthy();
    expect(screen.queryByTestId("coach-empty")).toBeNull();
  });

  it("loads the conversation once the connection returns", async () => {
    onlineManager.setOnline(false);
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({
          thread: thread(),
          messages: [question("What now?"), reply("Squats first.")],
        });
      throw new Error(`unexpected ${method} ${url}`);
    });
    renderScreen();
    expect(screen.queryByText("Loading your conversation…")).toBeNull();

    act(() => onlineManager.setOnline(true));

    expect(await screen.findByTestId("coach-reply")).toBeTruthy();
  });
});

describe("the /coach route bridge", () => {
  it("carries a header and an explanation on its own, so the address is never blank", () => {
    // The server render, which is what a typed address or a reload draws first:
    // the host has not been told anything yet and the layout has not hydrated.
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <CoachScreen userId={USER} coachName="Kai" aiEnabled />
      </QueryClientProvider>,
    );

    expect(html).toContain("<main");
    expect(html).toContain("Kai");
    expect(html).toContain("Opening your conversation");
  });

  it("steps aside once the host is presenting, leaving one main landmark", () => {
    stubOneTurn("Squats first.");
    renderScreen();

    expect(screen.queryByTestId("coach-route-loading")).toBeNull();
    expect(document.querySelectorAll("main, [role='main']")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Kai");
  });
});

describe("when a turn ends", () => {
  const CYCLE = "01936b3c-0000-7000-8000-00000000a021";
  const PLANNED = "01936b3c-0000-7000-8000-00000000a022";
  const EXERCISE = "01936b3c-0000-7000-8000-00000000a023";
  const bundle = (targetLoad: number) => ({
    exerciseId: EXERCISE,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetLoad,
    targetDurationSeconds: null,
  });
  const proposal = (after = 47.5) => ({
    proposalId: "01936b3c-0000-7000-8000-00000000a024",
    requestId: REQUEST,
    kind: "edit",
    cycleId: CYCLE,
    expectedRevision: 3,
    contextHash: "a".repeat(64),
    reason: "Every set hit the top of the range.",
    preview: {
      kind: "edit",
      cycleId: CYCLE,
      expectedRevision: 3,
      contextHash: "a".repeat(64),
      unit: "kg",
      changes: [
        {
          plannedExerciseId: PLANNED,
          dayOffset: 1,
          exerciseName: "Lateral Raise",
          mode: "permission",
          before: bundle(45),
          after: bundle(after),
          why: null,
        },
      ],
      warnings: [],
    },
  });

  function stubProposalTurn(offer: unknown) {
    stubNetwork((url, method) => {
      if (url === "/api/coach/threads" && method === "GET")
        return json({ threads: [thread()] });
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
        return json({ replayed: false, message: reply("Go up."), proposal: offer });
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return json({
          thread: thread(),
          messages: [question("Heavier?"), reply("Go up.")],
        });
      throw new Error(`unexpected ${method} ${url}`);
    });
  }

  it("says once that the coach answered", async () => {
    stubOneTurn("Squats first.");
    const user = renderScreen();

    await user.type(input(), "What now?");
    await user.click(send());

    await waitFor(() =>
      expect(screen.getByTestId("coach-status").textContent).toBe("Kai answered."),
    );
  });

  it("says the coach proposed a change, shrinks the composer and offers a jump to the decision", async () => {
    stubProposalTurn(proposal());
    const user = renderScreen();

    // Nothing waiting: the full composer and no jump.
    await screen.findByTestId("coach-question");
    expect(input().rows).toBe(3);
    expect(screen.queryByTestId("coach-review-jump")).toBeNull();

    await user.type(input(), "Heavier?");
    await user.click(send());

    await screen.findByTestId("coach-proposal");
    await waitFor(() =>
      expect(screen.getByTestId("coach-status").textContent).toBe(
        "Kai proposed a change.",
      ),
    );
    expect(input().rows).toBe(1);
    expect(screen.getByTestId("coach-footer").hasAttribute("data-reviewing")).toBe(
      true,
    );

    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    await user.click(screen.getByTestId("coach-review-jump"));

    expect(document.activeElement).toBe(screen.getByTestId("coach-proposal-approve"));
    expect(scrolled).toHaveBeenCalled();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("asks for no review when the proposal changes nothing", async () => {
    stubProposalTurn(proposal(45));
    const user = renderScreen();

    await screen.findByTestId("coach-question");
    await user.type(input(), "Heavier?");
    await user.click(send());

    await screen.findByTestId("coach-proposal-keep");
    expect(screen.queryByTestId("coach-review-jump")).toBeNull();
    expect(input().rows).toBe(3);
    // Under a card that says no change, the line says an answer came.
    await waitFor(() =>
      expect(screen.getByTestId("coach-status").textContent).toBe("Kai answered."),
    );
  });

  it("asks for no review when a replayed proposal brings no preview", async () => {
    stubProposalTurn({ ...proposal(), preview: null });
    const user = renderScreen();

    await screen.findByTestId("coach-question");
    await user.type(input(), "Heavier?");
    await user.click(send());

    await screen.findByTestId("coach-proposal-no-preview");
    expect(screen.queryByTestId("coach-review-jump")).toBeNull();
    expect(input().rows).toBe(3);
    await waitFor(() =>
      expect(screen.getByTestId("coach-status").textContent).toBe("Kai answered."),
    );
  });

  it("jumps to the box that Approve waits on before it jumps to an action", async () => {
    const DAY = "01936b3c-0000-7000-8000-00000000a025";
    stubProposalTurn({
      ...proposal(),
      kind: "skip",
      preview: {
        kind: "skip",
        cycleId: CYCLE,
        expectedRevision: 3,
        contextHash: "a".repeat(64),
        today: "2026-09-07",
        previewOnly: true,
        restDayId: DAY,
        moves: [
          {
            workoutDayId: DAY,
            name: "Upper",
            isRest: false,
            fromDate: "2026-09-07",
            toDate: "2026-09-08",
          },
        ],
        unavailableDates: ["2026-09-08"],
        consecutiveWorkouts: [],
        requiresAvailabilityConfirmation: true,
      },
    });
    const user = renderScreen();

    await screen.findByTestId("coach-question");
    await user.type(input(), "I am sore.");
    await user.click(send());
    await screen.findByTestId("coach-proposal-acknowledge");

    await user.click(screen.getByTestId("coach-review-jump"));
    expect(document.activeElement).toBe(
      screen.getByTestId("coach-proposal-acknowledge"),
    );

    // Ticked, the box has done its part and Approve is the next decision.
    await user.click(screen.getByTestId("coach-proposal-acknowledge"));
    await user.click(screen.getByTestId("coach-review-jump"));
    expect(document.activeElement).toBe(screen.getByTestId("coach-proposal-approve"));
  });

  it("scrolls a proposal that lands below the fold to its start, not its end", async () => {
    stubProposalTurn(proposal());
    const user = renderScreen();
    await screen.findByTestId("coach-question");
    const placed = HTMLElement.prototype.getBoundingClientRect;
    const layout = fakeTranscriptLayout();
    // The card's head sits 1400px down the content, below the pane once the
    // question is at the top.
    const CARD_AT = 1400;
    measured!.mockImplementation(function (this: HTMLElement) {
      if (this === layout.scroller) return new DOMRect(0, 0, 400, 400);
      if (this.dataset.author === "you")
        return new DOMRect(0, QUESTION_AT - layout.scroller.scrollTop, 400, 60);
      if (this.dataset.testid === "coach-proposal")
        return new DOMRect(0, CARD_AT - layout.scroller.scrollTop, 400, 500);
      return placed.call(this);
    });

    await user.type(input(), "Heavier?");
    await user.click(send());
    await screen.findByTestId("coach-proposal");

    await waitFor(() => {
      expect(layout.scroller.scrollTop).toBe(CARD_AT - 12);
    });
  });
});
