import { act, fireEvent, render, screen } from "@testing-library/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Providers } from "@/app/providers";
import {
  ACCOUNT_CHANNEL_NAME,
  AccountProvider,
  useAccount,
  useAccountCoordinator,
  useAccountSession,
} from "@/features/auth/account-provider";
import { activeAccount } from "@/lib/auth/active-account";
import { MISMATCH_RELOAD_KEY } from "@/lib/auth/mismatch-reload-guard";
import { authKeys } from "@/lib/query/keys";

/**
 * The real root provider, with only the network, the router's pathname and the
 * document reload stood in for.
 *
 * Everything else — the coordinator, the per-account QueryClients, the
 * focus/pageshow/cross-tab listeners and the companion cookie — is what the app
 * runs. The screens are probes: one shows the account state, one shows a
 * private query, one holds local form state.
 */

type SessionUser = {
  id: string;
  username: string;
  displayName: string;
  isAdmin: boolean;
};

const A: SessionUser = {
  id: "user-a",
  username: "a",
  displayName: "A",
  isAdmin: false,
};
const B: SessionUser = {
  id: "user-b",
  username: "b",
  displayName: "B",
  isAdmin: false,
};

/** Where the router says the app is; a change is an in-app navigation. */
let pathname = "/today";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));

type Held = { settle: (response: Response | Error) => void };

let sessionRequests: Held[];
let privateRequests: Array<{ release: (body: string) => void }>;
/** Private query functions that have finished, whatever became of their result. */
let privateSettled: number;

/**
 * An already-parsed body, so an answer lands within microtasks. A real
 * `Response` reads its body through a stream, which under a loaded test run can
 * take longer than any fixed wait.
 */
function json(body: unknown): Response {
  return { ok: true, status: 200, json: () => Promise.resolve(body) } as Response;
}

function setCookie(owner: string | null): void {
  document.cookie =
    owner === null
      ? "cyclefit_user=; max-age=0; path=/"
      : `cyclefit_user=${owner}; path=/`;
}

async function answerSession(answer: SessionUser | null | Error): Promise<void> {
  const next = sessionRequests.shift();
  if (next === undefined) throw new Error("No session request is waiting.");
  await act(async () => {
    next.settle(answer instanceof Error ? answer : json({ user: answer }));
    await Promise.resolve();
  });
  // Let the parsed body and the committed state flush.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function AccountProbe() {
  const account = useAccount();
  return (
    <p data-testid="account">{`${account.ownerId ?? "none"}|${account.epoch}|${account.status}`}</p>
  );
}

function PrivateProbe({ onRender }: { onRender?: (shown: string) => void }) {
  const query = useQuery({
    queryKey: ["private"],
    // Deliberately ignores the abort signal the query hands it.
    queryFn: () =>
      fetch("/api/private")
        .then((response) => response.text())
        .finally(() => {
          privateSettled += 1;
        }),
    retry: false,
  });
  const shown = query.data ?? "loading";
  onRender?.(shown);
  return <p data-testid="private">{shown}</p>;
}

function SessionObserver() {
  // The shape CoachHost uses: it observes the session entry and never asks.
  const session = useQuery<{ user: SessionUser | null }>({
    queryKey: authKeys.session(),
    queryFn: () => Promise.reject(new Error("observer only")),
    enabled: false,
  });
  return <p data-testid="session">{session.data?.user?.id ?? "unseeded"}</p>;
}

function TodayProbe() {
  // The shape Today uses: it asks for the session itself, cached as usual.
  const session = useQuery<{ user: SessionUser | null }>({
    queryKey: authKeys.session(),
    queryFn: () =>
      fetch("/api/auth/session").then(
        (response) => response.json() as Promise<{ user: SessionUser | null }>,
      ),
    retry: false,
  });
  if (session.isPending) return <p data-testid="today">loading</p>;
  const user = session.data?.user ?? null;
  return (
    <p data-testid="today">{user === null ? "Sign in" : `Hello ${user.displayName}`}</p>
  );
}

/** A public page, or Today, by the router's pathname. */
function RoutedScreen() {
  return usePathname() === "/today" ? <TodayProbe /> : <DraftField />;
}

function DraftField() {
  const [value, setValue] = useState("");
  return (
    <input
      aria-label="draft"
      value={value}
      onChange={(event) => setValue(event.target.value)}
    />
  );
}

function ClientProbe({ onClient }: { onClient: (client: unknown) => void }) {
  onClient(useQueryClient());
  return null;
}

let coordinatorHandle: ReturnType<typeof useAccountCoordinator> | null = null;

function CoordinatorHandle() {
  const coordinator = useAccountCoordinator();
  useEffect(() => {
    coordinatorHandle = coordinator;
  }, [coordinator]);
  return null;
}

beforeEach(() => {
  sessionRequests = [];
  privateRequests = [];
  privateSettled = 0;
  pathname = "/today";
  coordinatorHandle = null;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/session") {
        return new Promise<Response>((resolve, reject) => {
          sessionRequests.push({
            settle: (answer) =>
              answer instanceof Error ? reject(answer) : resolve(answer),
          });
        });
      }
      if (url === "/api/private") {
        return new Promise<Response>((resolve) => {
          privateRequests.push({ release: (body) => resolve(new Response(body)) });
        });
      }
      return Promise.reject(new Error(`Unexpected request ${url}`));
    }),
  );
});

afterEach(() => {
  setCookie(null);
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("account provider", () => {
  it("renders the offline shell and a known owner's local screens with no network", async () => {
    setCookie("user-a");

    render(
      <Providers>
        <AccountProbe />
      </Providers>,
    );

    expect(screen.getByTestId("account").textContent).toBe("user-a|0|checking");
    await answerSession(new TypeError("Failed to fetch"));

    expect(screen.getByTestId("account").textContent).toBe("user-a|0|offline");
  });

  it("gives the server render and hydration no owner, whatever the cookie says", () => {
    setCookie("user-a");

    const html = renderToStaticMarkup(
      <Providers>
        <AccountProbe />
      </Providers>,
    );

    // The prerendered shell is the same for everyone; who it belongs to is
    // decided after hydration.
    expect(html).toContain("none|0|checking");
    expect(sessionRequests).toHaveLength(0);
  });

  it("asks the server outside the query cache and seeds only the accepted answer", async () => {
    setCookie("user-a");

    render(
      <Providers>
        <SessionObserver />
      </Providers>,
    );

    expect(screen.getByTestId("session").textContent).toBe("unseeded");
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ cache: "no-store" });

    await answerSession(A);

    expect(screen.getByTestId("session").textContent).toBe("user-a");
  });

  it("keeps a departing owner's late response out of the next owner's screen", async () => {
    setCookie("user-a");
    // A cookie stuck on A that this tab already reloaded for once, so the
    // document settles on B in place and the old scope's response is still out.
    sessionStorage.setItem(
      MISMATCH_RELOAD_KEY,
      JSON.stringify({ hint: "user-a", answered: "user-b", at: Date.now() }),
    );
    const clients: unknown[] = [];
    const shown: string[] = [];

    render(
      <Providers>
        <ClientProbe onClient={(client) => clients.push(client)} />
        <PrivateProbe onRender={(value) => shown.push(value)} />
      </Providers>,
    );

    expect(privateRequests).toHaveLength(1);
    const departing = privateRequests[0]!;

    // The session actually belongs to B: the cookie was only a hint.
    await answerSession(B);

    expect(privateRequests).toHaveLength(2);
    expect(clients.at(-1)).not.toBe(clients[0]);

    departing.release("A's private data");
    await vi.waitFor(() => {
      expect(privateSettled).toBe(1);
    });
    // Its query function has returned; whatever it would write is queued as
    // microtasks, all of which run before this macrotask.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByTestId("private").textContent).toBe("loading");

    await act(async () => {
      privateRequests[1]!.release("B's private data");
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId("private").textContent).toBe("B's private data");
    });

    // Not once, in any render under either client.
    expect(shown).not.toContain("A's private data");
  });

  it("blocks private views as soon as a confirmed owner starts to leave", async () => {
    setCookie("user-a");

    render(
      <Providers>
        <CoordinatorHandle />
        <DraftField />
      </Providers>,
    );
    await answerSession(A);

    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "A's note" } });

    act(() => {
      coordinatorHandle!.begin({ destination: "/login" });
    });

    expect(screen.queryByLabelText("draft")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("account");

    // The transition failed and the server still says A: A comes back, in a
    // fresh epoch, with none of the state the departing tree held.
    const retry = coordinatorHandle!.verify();
    await answerSession(A);
    await act(async () => {
      await retry;
    });

    const field = screen.getByLabelText<HTMLInputElement>("draft");
    expect(field.value).toBe("");
  });

  it("replaces the document when focus reveals the cookie names someone else", async () => {
    setCookie("user-a");
    const reload = vi.fn();

    render(
      <AccountProvider deps={{ reload }}>
        <DraftField />
      </AccountProvider>,
    );
    await answerSession(A);

    setCookie("user-b");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    // On the cookie hint alone: the fresh document asks the server itself.
    expect(screen.queryByLabelText("draft")).toBeNull();
    expect(reload).toHaveBeenCalledExactlyOnceWith(window.location.href);
    expect(sessionRequests).toHaveLength(0);
  });

  it("rechecks identity when the page is restored from the back-forward cache", async () => {
    setCookie("user-a");

    render(
      <Providers>
        <AccountProbe />
      </Providers>,
    );
    await answerSession(A);
    expect(sessionRequests).toHaveLength(0);

    act(() => {
      const restored = new Event("pageshow") as PageTransitionEvent;
      Object.defineProperty(restored, "persisted", { value: true });
      window.dispatchEvent(restored);
    });

    expect(sessionRequests).toHaveLength(1);
  });

  it("rechecks when another tab announces a transition, and announces its own without ids", async () => {
    setCookie("user-a");
    const otherTab = new BroadcastChannel(ACCOUNT_CHANNEL_NAME);
    const heard: unknown[] = [];
    otherTab.onmessage = (event: MessageEvent) => heard.push(event.data);

    try {
      render(
        <Providers>
          <CoordinatorHandle />
          <AccountProbe />
        </Providers>,
      );
      await answerSession(A);

      otherTab.postMessage({ type: "account-changed" });
      await vi.waitFor(() => {
        expect(sessionRequests).toHaveLength(1);
      });
      await answerSession(A);

      act(() => {
        coordinatorHandle!.begin();
      });
      await vi.waitFor(() => {
        expect(heard).toHaveLength(1);
      });

      expect(heard).toEqual([{ type: "account-changed" }]);
      expect(JSON.stringify(heard)).not.toContain("user-a");
    } finally {
      otherTab.close();
    }
  });

  it("lets a screen that mounts after a signed-out answer ask the server itself", async () => {
    const { rerender } = render(
      <Providers>
        <AccountProbe />
      </Providers>,
    );
    await answerSession(null);
    expect(screen.getByTestId("account").textContent).toBe("none|0|anonymous");

    rerender(
      <Providers>
        <AccountProbe />
        <TodayProbe />
      </Providers>,
    );

    // "Nobody" is only true until someone signs in, so it is never handed to a
    // screen as a fresh answer.
    expect(sessionRequests).toHaveLength(1);
    await answerSession(null);
    expect(screen.getByTestId("today").textContent).toBe("Sign in");
  });

  it("moves to the new account at the next in-app navigation after a soft sign-in", async () => {
    pathname = "/register";
    // A new element each time, as a router re-render would give.
    const tree = () => (
      <Providers>
        <AccountProbe />
        <RoutedScreen />
      </Providers>
    );
    const { rerender } = render(tree());
    await answerSession(null);

    // Registration set the cookie and pushed a route; no focus, no reload.
    setCookie("user-b");
    pathname = "/today";
    rerender(tree());

    // Nothing renders for B until the server confirms B.
    expect(screen.queryByTestId("today")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("account");
    expect(sessionRequests).toHaveLength(1);

    await answerSession(B);

    expect(screen.getByTestId("account").textContent).toBe("user-b|1|verified");
    expect(screen.getByTestId("today").textContent).toBe("Hello B");
  });

  it("leaves before the next screen after a soft sign-out", async () => {
    setCookie("user-a");
    pathname = "/settings";
    const reload = vi.fn();
    const tree = () => (
      <AccountProvider deps={{ reload }}>
        <RoutedScreen />
      </AccountProvider>
    );
    const { rerender } = render(tree());
    await answerSession(A);
    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "A's note" } });

    // Sign-out cleared the cookie and pushed the login route.
    setCookie(null);
    pathname = "/login";
    rerender(tree());

    // Replaced at the navigation, before the login form can take any input,
    // and onto the route the router was going to rather than the address bar.
    expect(screen.queryByLabelText("draft")).toBeNull();
    expect(reload).toHaveBeenCalledExactlyOnceWith("/login");
  });

  it("replaces a page opened for the cookie's owner when the server names someone else", async () => {
    setCookie("user-a");
    const reload = vi.fn();

    render(
      <AccountProvider deps={{ reload }}>
        <DraftField />
      </AccountProvider>,
    );
    // Another tab signed in as B after this page was requested for A.
    setCookie("user-b");
    await answerSession(A);
    await answerSession(B);

    expect(screen.queryByLabelText("draft")).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("stops offering the signed-in answer once the server says the session ended", async () => {
    setCookie("user-a");

    render(
      <Providers>
        <SessionObserver />
      </Providers>,
    );
    await answerSession(A);
    expect(screen.getByTestId("session").textContent).toBe("user-a");

    // Revoked elsewhere; the cookie still names A's local queue.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await answerSession(null);

    expect(screen.getByTestId("session").textContent).toBe("unseeded");
  });

  it("asks the server again when a screen invalidates the session it seeded", async () => {
    setCookie("user-a");

    function GreetingProbe() {
      const session = useAccountSession();
      const queryClient = useQueryClient();
      return (
        <>
          <p data-testid="greeting">{session?.user?.displayName ?? "nobody"}</p>
          <button
            type="button"
            data-testid="renamed"
            onClick={() =>
              void queryClient.invalidateQueries({ queryKey: authKeys.all })
            }
          />
        </>
      );
    }

    render(
      <Providers>
        <GreetingProbe />
      </Providers>,
    );
    await answerSession(A);
    expect(screen.getByTestId("greeting").textContent).toBe("A");

    // A rename saved elsewhere invalidates the session entry the provider
    // seeded; the greeting follows the server's new answer, not the seed.
    await act(async () => {
      fireEvent.click(screen.getByTestId("renamed"));
      await Promise.resolve();
    });
    expect(sessionRequests).toHaveLength(1);
    await answerSession({ ...A, displayName: "A Prime" });

    expect(screen.getByTestId("greeting").textContent).toBe("A Prime");
    expect(sessionRequests).toHaveLength(0);
  });

  it("lets account-bound work outside React see the owner from the first effect", async () => {
    setCookie("user-a");
    const seen: unknown[] = [];
    function EffectProbe() {
      useEffect(() => {
        seen.push(activeAccount());
      }, []);
      return null;
    }

    const { unmount } = render(
      <Providers>
        <EffectProbe />
      </Providers>,
    );

    expect(seen).toEqual([{ ownerId: "user-a", epoch: 0 }]);
    await answerSession(A);
    expect(activeAccount()).toEqual({ ownerId: "user-a", epoch: 0 });

    unmount();
    expect(activeAccount()).toBeNull();
  });

  it("keeps a public form's state when it begins a sign-in", async () => {
    render(
      <Providers>
        <CoordinatorHandle />
        <DraftField />
      </Providers>,
    );
    await answerSession(null);

    fireEvent.change(screen.getByLabelText("draft"), {
      target: { value: "new-lifter" },
    });
    act(() => {
      coordinatorHandle!.begin();
    });

    expect(screen.getByLabelText<HTMLInputElement>("draft").value).toBe("new-lifter");
  });
});
