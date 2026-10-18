import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationsSection } from "@/features/settings/notifications-section";
import { PreferencesScreen } from "@/features/settings/preferences-screen";
import { topicMirrorStorageKey } from "@/lib/push/client";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
} from "@/lib/push/contract";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

/**
 * The client half of the notification contract; the server half is
 * tests/unit/push-routes.test.ts and tests/integration/push.test.ts.
 *
 * What is worth proving is what the user is shown and what goes on the wire: a
 * browser that cannot subscribe is told so instead of being offered a switch
 * that cannot work, a deployment with the flag off renders nothing at all, the
 * enable flow asks for permission before it subscribes and posts what the
 * browser produced, and a topic switch replaces every topic in one PUT.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  resetSyncEngine: vi.fn(),
  useSyncEngine: () => ({ state: { pendingCount: 0 } }),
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

const ENDPOINT = "https://push.example.com/subscription/abc";

type Sent = { url: string; method: string; body: unknown };

let sent: Sent[] = [];
let stored: NotificationPreferences = DEFAULT_NOTIFICATION_PREFERENCES;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * A browser that can receive push.
 *
 * jsdom has neither `PushManager` nor `Notification`, which is exactly the
 * "unsupported browser" case one of these tests wants — so the capable browser
 * is assembled here rather than assumed. `subscribed` decides whether this
 * browser already holds a subscription, which is what makes the topic switches
 * render without a tap.
 */
function stubPushBrowser(
  options: { permission?: NotificationPermission; subscribed?: boolean } = {},
): {
  subscribe: ReturnType<typeof vi.fn>;
  unsubscribe: ReturnType<typeof vi.fn>;
  requestPermission: ReturnType<typeof vi.fn>;
} {
  const subscription = {
    endpoint: ENDPOINT,
    expirationTime: null,
    unsubscribe: vi.fn(() => Promise.resolve(true)),
    toJSON: () => ({
      endpoint: ENDPOINT,
      keys: { p256dh: "a-public-key", auth: "an-auth-secret" },
    }),
  };

  let existing: typeof subscription | null =
    options.subscribed === true ? subscription : null;

  const subscribe = vi.fn(() => {
    existing = subscription;
    return Promise.resolve(subscription);
  });

  const requestPermission = vi.fn(() =>
    Promise.resolve(options.permission ?? "granted"),
  );

  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { requestPermission });

  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      getRegistration: () =>
        Promise.resolve({
          pushManager: {
            subscribe,
            getSubscription: () => Promise.resolve(existing),
          },
        }),
    },
  });

  return {
    subscribe,
    unsubscribe: subscription.unsubscribe,
    requestPermission,
  };
}

/** Serves the two routes the section talks to and records every call. */
function stubFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      sent.push({ url, method, body });

      if (url === "/api/push/vapid-key") {
        return Promise.resolve(json({ publicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib" }));
      }
      if (url === "/api/settings/notifications" && method === "GET") {
        return Promise.resolve(json({ preferences: stored }));
      }
      if (url === "/api/settings/notifications" && method === "PUT") {
        stored = body as NotificationPreferences;
        return Promise.resolve(json({ preferences: stored }));
      }
      if (url === "/api/push/subscriptions") {
        return Promise.resolve(json({ subscription: { id: "s1" }, removed: true }));
      }

      throw new Error(`unexpected fetch ${method} ${url}`);
    }),
  );
}

function renderSection(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <NotificationsSection />
    </QueryClientProvider>,
  );
}

/** Consent as it would come back from the server. */
function preferences(
  overrides: Partial<NotificationPreferences> = {},
): NotificationPreferences {
  return { ...DEFAULT_NOTIFICATION_PREFERENCES, ...overrides };
}

/** The topic mirror belongs to an account; nothing is mirrored while none is bound. */
let account: FakeAccount;

beforeEach(() => {
  account = bindFakeAccount("user-1");
  sent = [];
  stored = DEFAULT_NOTIFICATION_PREFERENCES;
  localStorage.clear();
  // Not installed, unless a test says otherwise.
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  stubFetch();
});

afterEach(() => {
  account.unbind();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("a browser that cannot receive push", () => {
  it("says so instead of offering a switch that cannot work", () => {
    // jsdom as it comes: no PushManager, no Notification, no service worker.
    renderSection();

    expect(screen.getByTestId("push-unsupported")).toBeDefined();
    expect(screen.queryByTestId("push-enable")).toBeNull();
    // Nothing is asked of the server either — the section is not a client of a
    // route it has no use for.
    expect(sent).toEqual([]);
  });
});

describe("an uninstalled iOS Safari", () => {
  it("is told to install CycleFit first", () => {
    stubPushBrowser();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
    );

    renderSection();

    expect(screen.getByTestId("push-install-first")).toBeDefined();
    expect(screen.queryByTestId("push-enable")).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe("a deployment with the flag off", () => {
  it("renders no notification section on the settings screen at all", async () => {
    stubPushBrowser();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/settings/preferences") {
          return Promise.resolve(
            json({ error: { code: "internal", message: "offline" } }, 503),
          );
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    // `pushEnabled` omitted, which is how the settings page renders it when
    // `ENABLE_PUSH` is off.
    render(
      <QueryClientProvider client={queryClient}>
        <PreferencesScreen
          displayName="Sam"
          version="0.1.0"
          notice={null}
          signIn={{ hasPassword: true, passkeys: 0 }}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("preferences-load-error")).toBeDefined();
    });

    expect(screen.queryByTestId("notifications")).toBeNull();
    expect(screen.queryByTestId("push-enable")).toBeNull();
    expect(screen.queryByTestId("push-unsupported")).toBeNull();
  });
});

describe("the enable flow", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
  });

  it("asks for permission, subscribes, posts the subscription and turns one topic on", async () => {
    const push = stubPushBrowser();
    renderSection();

    const master = await screen.findByTestId("push-enable");
    await waitFor(() => {
      expect(master.getAttribute("disabled")).toBeNull();
    });

    await userEvent.click(master);

    await waitFor(() => {
      expect(screen.getByTestId("push-topic-rest_complete")).toBeDefined();
    });

    expect(push.requestPermission).toHaveBeenCalled();
    // The key is served, not bundled, and it reaches `subscribe` as bytes.
    expect(sent.some((call) => call.url === "/api/push/vapid-key")).toBe(true);
    expect(push.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: expect.any(Uint8Array),
    });

    const posted = sent.find(
      (call) => call.url === "/api/push/subscriptions" && call.method === "POST",
    );
    expect(posted?.body).toEqual({
      endpoint: ENDPOINT,
      keys: { p256dh: "a-public-key", auth: "an-auth-secret" },
      expirationTime: null,
    });

    // Exactly one topic: consent is per topic, and five from one tap would be
    // consent nobody gave.
    expect(stored.topics).toEqual({
      ...DEFAULT_NOTIFICATION_PREFERENCES.topics,
      rest_complete: true,
    });
    expect(
      screen.getByTestId("push-topic-rest_complete").getAttribute("aria-checked"),
    ).toBe("true");
    // …and the device mirror the rest timer reads is written with it.
    expect(localStorage.getItem(topicMirrorStorageKey("user-1"))).toBe("rest_complete");
  });

  it("subscribes nobody and saves nothing when the account changed while permission was asked", async () => {
    const push = stubPushBrowser();
    let grant: (permission: NotificationPermission) => void = () => undefined;
    push.requestPermission.mockImplementation(
      () =>
        new Promise<NotificationPermission>((resolve) => {
          grant = resolve;
        }),
    );
    renderSection();

    const master = await screen.findByTestId("push-enable");
    await waitFor(() => {
      expect(master.getAttribute("disabled")).toBeNull();
    });
    await userEvent.click(master);
    expect(push.requestPermission).toHaveBeenCalled();

    // The prompt can stay up for as long as the person likes; another tab
    // signs in as someone else meanwhile.
    account.switchTo("user-2");
    await act(async () => {
      grant("granted");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(push.subscribe).not.toHaveBeenCalled();
    // It stops at the first check after the prompt, before asking for anything
    // on the next account's behalf.
    expect(sent.some((call) => call.url === "/api/push/vapid-key")).toBe(false);
    expect(sent.some((call) => call.url === "/api/push/subscriptions")).toBe(false);
    expect(sent.some((call) => call.method === "PUT")).toBe(false);
    expect(screen.queryByTestId("push-error")).toBeNull();
  });

  it("says so plainly when the browser refuses permission", async () => {
    stubPushBrowser({ permission: "denied" });
    renderSection();

    const master = await screen.findByTestId("push-enable");
    await waitFor(() => {
      expect(master.getAttribute("disabled")).toBeNull();
    });

    await userEvent.click(master);

    await waitFor(() => {
      expect(screen.getByTestId("push-denied")).toBeDefined();
    });
    expect(sent.some((call) => call.url === "/api/push/subscriptions")).toBe(false);
    expect(screen.queryByTestId("push-topic-rest_complete")).toBeNull();
  });
});

describe("a subscribed browser", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    stored = preferences({
      topics: { ...DEFAULT_NOTIFICATION_PREFERENCES.topics, rest_complete: true },
    });
  });

  it("replaces every topic in one PUT and leaves the others alone", async () => {
    stubPushBrowser({ subscribed: true });
    renderSection();

    const toggle = await screen.findByTestId("push-topic-cycle_ending");
    await waitFor(() => {
      expect(toggle.getAttribute("disabled")).toBeNull();
    });

    await userEvent.click(toggle);

    await waitFor(() => {
      expect(
        sent.some(
          (call) => call.url === "/api/settings/notifications" && call.method === "PUT",
        ),
      ).toBe(true);
    });

    const put = sent.find(
      (call) => call.url === "/api/settings/notifications" && call.method === "PUT",
    );
    expect(put?.body).toEqual({
      topics: {
        ...DEFAULT_NOTIFICATION_PREFERENCES.topics,
        rest_complete: true,
        cycle_ending: true,
      },
      reminderLocalTime: null,
    });
  });

  it("offers a reminder time only once the reminder itself is on", async () => {
    stubPushBrowser({ subscribed: true });
    renderSection();

    const reminder = await screen.findByTestId("push-topic-workout_reminder");
    expect(screen.queryByTestId("push-reminder-time")).toBeNull();

    await userEvent.click(reminder);

    await waitFor(() => {
      expect(screen.getByTestId("push-reminder-time")).toBeDefined();
    });
  });
});

describe("turning notifications off", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    stored = preferences({
      topics: { ...DEFAULT_NOTIFICATION_PREFERENCES.topics, rest_complete: true },
      reminderLocalTime: "18:30",
    });
  });

  it("unsubscribes this browser, tells the server, and clears every topic", async () => {
    const push = stubPushBrowser({ subscribed: true });
    renderSection();

    const master = await screen.findByTestId("push-enable");
    await waitFor(() => {
      expect(master.getAttribute("aria-checked")).toBe("true");
      expect(master.getAttribute("disabled")).toBeNull();
    });

    await userEvent.click(master);

    await waitFor(() => {
      expect(master.getAttribute("aria-checked")).toBe("false");
    });

    expect(push.unsubscribe).toHaveBeenCalled();
    const removed = sent.find(
      (call) => call.url === "/api/push/subscriptions" && call.method === "DELETE",
    );
    expect(removed?.body).toEqual({ endpoint: ENDPOINT });

    await waitFor(() => {
      expect(stored.topics).toEqual(DEFAULT_NOTIFICATION_PREFERENCES.topics);
    });
    // The reminder time is a setting rather than consent, so it survives and
    // turning notifications back on does not lose it.
    expect(stored.reminderLocalTime).toBe("18:30");
    expect(localStorage.getItem(topicMirrorStorageKey("user-1"))).toBe("");
    expect(screen.queryByTestId("push-topic-rest_complete")).toBeNull();
  });
});
