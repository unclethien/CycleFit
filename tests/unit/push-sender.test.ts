import { createDecipheriv, createECDH, createHmac, randomBytes } from "node:crypto";

import * as webpush from "web-push";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
  type PushMessage,
  type TopicSwitches,
} from "@/lib/push/contract";
import {
  createTestOnlyPublicHttp,
  requestPublicHttp,
  type PublicHttpResult,
} from "@/server/media/public-http";
import {
  createPushSender,
  type PushHttp,
  type PushRequestBuilder,
} from "@/server/push/send";
import * as repository from "@/server/push/subscriptions";

import {
  closeFixtures,
  scriptedResolver,
  startFixture,
  V4,
  type Fixture,
  type Handler,
} from "../support/loopback-http";
import { createTestCertificates } from "../support/test-certificates";

/**
 * The sending decision (docs/PWA.md "Web Push").
 *
 * The repository is mocked, so what is under test is exactly the part that
 * must never be wrong: consent is checked before anything is sent, the same
 * event is never sent twice, an endpoint the push service says is gone is
 * forgotten, a stored endpoint that names no push service is never sent to,
 * and a failure is recorded rather than swallowed.
 *
 * Two kinds of transport. Most cases double both the request builder and the
 * pinned HTTP call, so a status is whatever the case says it is. The last
 * block builds the request with the real `web-push` and sends it through the
 * real pinned transport to a TLS server on loopback, then decrypts what
 * arrived. The push URL is rewritten to that server on the way out — there is
 * no certificate for a push service's name here, and no test may reach one.
 */

vi.mock("@/server/env", () => ({ env: { ENABLE_PUSH: false } }));
// `web-push` 4 is an ES module, whose exports cannot be spied on in place.
// Its own sender is replaced instead, rejecting rather than calling through:
// a regression to it would otherwise reach the real push service before an
// assertion fails. Nothing here may call it.
vi.mock("web-push", async (importOriginal) => ({
  ...(await importOriginal<typeof webpush>()),
  sendNotification: vi.fn(() =>
    Promise.reject(new Error("sendNotification must not be called")),
  ),
}));
vi.mock("@/server/push/subscriptions", () => ({
  readNotificationPreferences: vi.fn(),
  listPushSubscriptions: vi.fn(),
  claimDelivery: vi.fn(),
  markDelivery: vi.fn(),
  touchSubscription: vi.fn(),
  deleteSubscriptionByEndpoint: vi.fn(),
}));

const PUSH_ENV = {
  vapidSubject: "mailto:test@example.com",
  vapidPublicKey: "a-public-key",
  vapidPrivateKey: "a-private-key",
};

const MESSAGE: PushMessage = {
  title: "Your cycle is nearly over",
  body: "Two days left in this cycle.",
  url: "/plan",
  tag: "cycle-ending:c1",
};

const SUBSCRIPTION = {
  id: "s1",
  endpoint: "https://fcm.googleapis.com/fcm/send/one",
  keys: { p256dh: "key", auth: "auth" },
};

/** What the builder double hands back: the shape `web-push` produces. */
const BUILT_HEADERS = {
  TTL: 2419200,
  "Content-Length": 7,
  "Content-Type": "application/octet-stream",
  "Content-Encoding": "aes128gcm",
  Authorization: "vapid t=token, k=key",
  Urgency: "normal",
};

/** A `web-push`-shaped request builder that opens nothing. */
function builder(
  build: PushRequestBuilder["generateRequestDetails"] = () => ({
    headers: BUILT_HEADERS,
    body: Buffer.from("sealed!"),
  }),
) {
  return { setVapidDetails: vi.fn(), generateRequestDetails: vi.fn(build) };
}

/** A pinned-transport answer with the given status. */
function answer(status: number) {
  return {
    ok: true as const,
    status,
    headers: new Headers(),
    remoteAddress: "203.0.113.10",
    readBody: vi.fn(() =>
      Promise.resolve({ ok: true as const, bytes: new Uint8Array() }),
    ),
    discard: vi.fn(),
  };
}

/** A pinned transport whose answer each case decides, per URL. */
function http(respond: (url: string) => PublicHttpResult = () => answer(201)) {
  return vi.fn<PushHttp>((url) => Promise.resolve(respond(url.toString())));
}

const mocked = {
  preferences: vi.mocked(repository.readNotificationPreferences),
  subscriptions: vi.mocked(repository.listPushSubscriptions),
  claim: vi.mocked(repository.claimDelivery),
  mark: vi.mocked(repository.markDelivery),
  touch: vi.mocked(repository.touchSubscription),
  remove: vi.mocked(repository.deleteSubscriptionByEndpoint),
};

/** Consent with `cycle_ending` on, since that is the topic these cases send. */
function preferences(overrides: Partial<TopicSwitches> = {}): NotificationPreferences {
  return {
    topics: {
      ...DEFAULT_NOTIFICATION_PREFERENCES.topics,
      cycle_ending: true,
      ...overrides,
    },
    reminderLocalTime: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.preferences.mockResolvedValue(preferences());
  mocked.subscriptions.mockResolvedValue([SUBSCRIPTION]);
  mocked.claim.mockResolvedValue("d1");
  mocked.mark.mockResolvedValue(undefined);
  mocked.touch.mockResolvedValue(undefined);
  mocked.remove.mockResolvedValue(undefined);
});

afterEach(closeFixtures);

describe("createPushSender", () => {
  it("signs with the configured VAPID identity once, at construction", () => {
    const webpushDouble = builder();
    createPushSender({ webpush: webpushDouble, http: http(), env: PUSH_ENV });

    expect(webpushDouble.setVapidDetails).toHaveBeenCalledWith(
      "mailto:test@example.com",
      "a-public-key",
      "a-private-key",
    );
  });

  it("builds the payload the contract describes and POSTs it through the pinned transport", async () => {
    const webpushDouble = builder();
    const transport = http();
    const sender = createPushSender({
      webpush: webpushDouble,
      http: transport,
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 1, failed: 0, removed: 0 });

    const [subscription, payload] =
      webpushDouble.generateRequestDetails.mock.calls[0] ?? [];
    expect(subscription).toEqual(SUBSCRIPTION);
    expect(JSON.parse(payload ?? "")).toEqual({ topic: "cycle_ending", ...MESSAGE });

    expect(transport).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION.endpoint, {
      method: "POST",
      // Header values as text, the way the wire carries them.
      headers: {
        TTL: "2419200",
        "Content-Length": "7",
        "Content-Type": "application/octet-stream",
        "Content-Encoding": "aes128gcm",
        Authorization: "vapid t=token, k=key",
        Urgency: "normal",
      },
      body: Buffer.from("sealed!"),
      timeoutMs: 10_000,
      maxBodyBytes: 16 * 1024,
    });
    // The answer is never left holding a connection open.
    const response = await vi.mocked(transport).mock.results[0]?.value;
    expect((response as ReturnType<typeof answer>).discard).toHaveBeenCalledOnce();

    // A successful delivery leaves the claimed row as it was: `sent` is what
    // it was inserted as, so the happy path costs one write, not two.
    expect(mocked.mark).not.toHaveBeenCalled();
    expect(mocked.touch).toHaveBeenCalledWith("s1", expect.any(Date));
  });

  it("counts every 2xx as delivered", async () => {
    for (const status of [200, 201, 202, 204, 299]) {
      const sender = createPushSender({
        webpush: builder(),
        http: http(() => answer(status)),
        env: PUSH_ENV,
      });

      expect(
        await sender.sendToUser(
          "u1",
          "cycle_ending",
          MESSAGE,
          `cycle:${String(status)}`,
        ),
        String(status),
      ).toEqual({ status: "attempted", sent: 1, failed: 0, removed: 0 });
    }
    expect(mocked.remove).not.toHaveBeenCalled();
  });

  it("sends nothing for a topic that is off", async () => {
    mocked.preferences.mockResolvedValue(preferences({ cycle_ending: false }));
    const transport = http();
    const sender = createPushSender({
      webpush: builder(),
      http: transport,
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "topic_off" });
    expect(transport).not.toHaveBeenCalled();
    // Consent is checked before the dedupe key is spent, so turning the topic
    // on later still sees the next event.
    expect(mocked.claim).not.toHaveBeenCalled();
  });

  it("sends nothing when the event has already been notified", async () => {
    mocked.claim.mockResolvedValue(null);
    const transport = http();
    const sender = createPushSender({
      webpush: builder(),
      http: transport,
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "duplicate" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("does not spend the dedupe key when there is nowhere to send", async () => {
    mocked.subscriptions.mockResolvedValue([]);
    const sender = createPushSender({
      webpush: builder(),
      http: http(),
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "no_subscriptions" });
    expect(mocked.claim).not.toHaveBeenCalled();
  });

  it("forgets a subscription the push service says is gone", async () => {
    const gone = {
      ...SUBSCRIPTION,
      id: "s2",
      endpoint: "https://updates.push.services.mozilla.com/wpush/v2/two",
    };
    mocked.subscriptions.mockResolvedValue([SUBSCRIPTION, gone]);

    const sender = createPushSender({
      webpush: builder(),
      http: http((url) => answer(url === gone.endpoint ? 410 : 201)),
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 1, failed: 1, removed: 1 });
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith(gone.endpoint);
    // One endpoint still took it, so the delivery stands as sent.
    expect(mocked.mark).not.toHaveBeenCalled();
  });

  it("treats a 404 the same as a 410", async () => {
    const sender = createPushSender({
      webpush: builder(),
      http: http(() => answer(404)),
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 0, failed: 1, removed: 1 });
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION.endpoint);
    // Every endpoint gone is a different fact from every endpoint failing.
    expect(mocked.mark).toHaveBeenCalledWith(
      "d1",
      "expired",
      "Received unexpected response code 404",
    );
  });

  it("records a failure and keeps a subscription that merely failed", async () => {
    for (const status of [500, 429, 400, 403, 301, 100]) {
      vi.clearAllMocks();
      mocked.preferences.mockResolvedValue(preferences());
      mocked.subscriptions.mockResolvedValue([SUBSCRIPTION]);
      mocked.claim.mockResolvedValue("d1");

      const sender = createPushSender({
        webpush: builder(),
        http: http(() => answer(status)),
        env: PUSH_ENV,
      });

      const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

      expect(result, String(status)).toEqual({
        status: "attempted",
        sent: 0,
        failed: 1,
        removed: 0,
      });
      expect(mocked.remove).not.toHaveBeenCalled();
      expect(mocked.mark).toHaveBeenCalledWith(
        "d1",
        "failed",
        `Received unexpected response code ${String(status)}`,
      );
    }
  });

  it("records a refusal of the transport as a failure and keeps the row", async () => {
    for (const reason of ["private_host", "unreachable", "not_http"] as const) {
      vi.clearAllMocks();
      mocked.preferences.mockResolvedValue(preferences());
      mocked.subscriptions.mockResolvedValue([SUBSCRIPTION]);
      mocked.claim.mockResolvedValue("d1");

      const sender = createPushSender({
        webpush: builder(),
        http: http(() => ({ ok: false, reason })),
        env: PUSH_ENV,
      });

      const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

      expect(result, reason).toEqual({
        status: "attempted",
        sent: 0,
        failed: 1,
        removed: 0,
      });
      expect(mocked.remove).not.toHaveBeenCalled();
      expect(mocked.mark).toHaveBeenCalledWith(
        "d1",
        "failed",
        `Push service could not be reached (${reason})`,
      );
    }
  });

  it("records a request that could not be built and sends nothing for it", async () => {
    const transport = http();
    const sender = createPushSender({
      webpush: builder(() => {
        throw new Error("The subscription p256dh value should be 65 bytes long.");
      }),
      http: transport,
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 0, failed: 1, removed: 0 });
    expect(transport).not.toHaveBeenCalled();
    expect(mocked.remove).not.toHaveBeenCalled();
    expect(mocked.mark).toHaveBeenCalledWith(
      "d1",
      "failed",
      "The subscription p256dh value should be 65 bytes long.",
    );
  });

  it("records a transport that throws and still sends to the next browser", async () => {
    const other = {
      ...SUBSCRIPTION,
      id: "s2",
      endpoint: "https://web.push.apple.com/two",
    };
    mocked.subscriptions.mockResolvedValue([SUBSCRIPTION, other]);
    const sender = createPushSender({
      webpush: builder(),
      http: vi.fn<PushHttp>((url) =>
        url === SUBSCRIPTION.endpoint
          ? Promise.reject(new Error("socket hang up"))
          : Promise.resolve(answer(201)),
      ),
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 1, failed: 1, removed: 0 });
    expect(mocked.touch).toHaveBeenCalledExactlyOnceWith("s2", expect.any(Date));
    expect(mocked.remove).not.toHaveBeenCalled();
  });

  it("forgets a stored endpoint that names no push service, without sending to it", async () => {
    // Stored before the allowlist existed, or written behind the route's back:
    // either way a host that is not a push service can never deliver.
    const rogue = {
      ...SUBSCRIPTION,
      id: "s3",
      endpoint: "https://10.0.0.5:8443/internal",
    };
    mocked.subscriptions.mockResolvedValue([rogue, SUBSCRIPTION]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const webpushDouble = builder();
    const transport = http();
    const sender = createPushSender({
      webpush: webpushDouble,
      http: transport,
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 1, failed: 0, removed: 0 });
    expect(webpushDouble.generateRequestDetails).toHaveBeenCalledOnce();
    expect(webpushDouble.generateRequestDetails.mock.calls[0]?.[0]).toEqual(
      SUBSCRIPTION,
    );
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0]?.[0]).toBe(SUBSCRIPTION.endpoint);
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith(rogue.endpoint);
    // The row is named in the log by id; the endpoint is a delivery capability.
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain("s3");
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("10.0.0.5");
    warn.mockRestore();
  });

  it("spends no dedupe key when every stored endpoint names no push service", async () => {
    const rogue = { ...SUBSCRIPTION, endpoint: "http://fcm.googleapis.com/fcm/send/a" };
    mocked.subscriptions.mockResolvedValue([rogue]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const transport = http();
    const sender = createPushSender({
      webpush: builder(),
      http: transport,
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "no_subscriptions" });
    expect(transport).not.toHaveBeenCalled();
    expect(mocked.claim).not.toHaveBeenCalled();
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith(rogue.endpoint);
    warn.mockRestore();
  });

  it("builds and sends for the normalised endpoint and sweeps the row as it was stored", async () => {
    const spelled = {
      ...SUBSCRIPTION,
      endpoint: "https://FCM.googleapis.com:443/fcm/send/one",
    };
    mocked.subscriptions.mockResolvedValue([spelled]);
    const webpushDouble = builder();
    const transport = http(() => answer(410));
    const sender = createPushSender({
      webpush: webpushDouble,
      http: transport,
      env: PUSH_ENV,
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 0, failed: 1, removed: 1 });
    // `web-push` derives the VAPID audience from the endpoint with its own
    // parser; both it and the transport get the WHATWG form, so neither can
    // read a different host out of the stored spelling.
    const normalised = "https://fcm.googleapis.com/fcm/send/one";
    expect(webpushDouble.generateRequestDetails.mock.calls[0]?.[0].endpoint).toBe(
      normalised,
    );
    expect(transport.mock.calls[0]?.[0]).toBe(normalised);
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith(spelled.endpoint);
  });

  it("refuses to send a payload the contract would not accept", async () => {
    const transport = http();
    const sender = createPushSender({
      webpush: builder(),
      http: transport,
      env: PUSH_ENV,
    });

    await expect(
      sender.sendToUser(
        "u1",
        "cycle_ending",
        { ...MESSAGE, url: "https://elsewhere.example.com" },
        "cycle:c1",
      ),
    ).rejects.toThrow();

    expect(transport).not.toHaveBeenCalled();
  });
});

describe("the real request over the pinned transport", () => {
  /** Minted for this run and never written anywhere; see tests/support. */
  const certs = createTestCertificates();
  const withCa = createTestOnlyPublicHttp({ loopback: ["127.0.0.1"], ca: certs.ca });

  /** A browser's side of the subscription: its key pair and auth secret. */
  function browserKeys() {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const auth = randomBytes(16);
    return {
      ecdh,
      auth,
      keys: {
        p256dh: ecdh.getPublicKey().toString("base64url"),
        auth: auth.toString("base64url"),
      },
    };
  }

  const hmac = (key: Buffer, ...data: Buffer[]) => {
    const mac = createHmac("sha256", key);
    for (const part of data) mac.update(part);
    return mac.digest();
  };

  /** RFC 8291 / RFC 8188 decryption, as a browser would do it. */
  function decrypt(body: Buffer, ecdh: ReturnType<typeof createECDH>, auth: Buffer) {
    const salt = body.subarray(0, 16);
    const idLength = body[20] ?? 0;
    const serverKey = body.subarray(21, 21 + idLength);
    const sealed = body.subarray(21 + idLength);

    const shared = ecdh.computeSecret(serverKey);
    const keyInfo = Buffer.concat([
      Buffer.from("WebPush: info\0"),
      ecdh.getPublicKey(),
      serverKey,
    ]);
    const ikm = hmac(hmac(auth, shared), keyInfo, Buffer.from([1]));
    const prk = hmac(salt, ikm);
    const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(
      0,
      16,
    );
    const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(
      0,
      12,
    );

    const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
    decipher.setAuthTag(sealed.subarray(-16));
    const padded = Buffer.concat([
      decipher.update(sealed.subarray(0, -16)),
      decipher.final(),
    ]);
    // The last record ends in a 0x02 delimiter followed by optional zeros.
    return padded.subarray(0, padded.lastIndexOf(2)).toString("utf8");
  }

  /** Records what arrived and answers with the status the case wants. */
  function pushService(status: number): { handler: Handler; bodies: Buffer[] } {
    const bodies: Buffer[] = [];
    const handler: Handler = (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        bodies.push(Buffer.concat(chunks));
        res.writeHead(status);
        res.end();
      });
    };
    return { handler, bodies };
  }

  /**
   * The pinned transport, aimed at the fixture: the push URL keeps its path
   * and loses its host, and the one lookup is scripted.
   */
  function toFixture(
    fixture: Fixture,
    transport: PushHttp,
  ): PushHttp & { urls: string[] } {
    const urls: string[] = [];
    const aimed: PushHttp = (url, request) => {
      urls.push(url.toString());
      const { pathname, search } = new URL(url);
      return transport(
        `https://media.example.com:${String(fixture.port)}${pathname}${search}`,
        {
          ...request,
          resolve: scriptedResolver(V4),
        },
      );
    };
    return Object.assign(aimed, { urls });
  }

  /** A VAPID pair for this run only; nothing prints it. */
  function vapidEnv() {
    const pair = webpush.generateVAPIDKeys();
    return {
      vapidSubject: "mailto:test@example.com",
      vapidPublicKey: pair.publicKey,
      vapidPrivateKey: pair.privateKey,
    };
  }

  it("POSTs the encrypted payload with the Web Push headers, and nothing else opens a socket", async () => {
    const { handler, bodies } = pushService(201);
    const fixture = await startFixture("127.0.0.1", handler, certs.media);
    const browser = browserKeys();
    mocked.subscriptions.mockResolvedValue([{ ...SUBSCRIPTION, keys: browser.keys }]);
    const env = vapidEnv();
    const transport = toFixture(fixture, withCa);

    const sendNotification = vi.mocked(webpush.sendNotification);
    sendNotification.mockClear();
    const sender = createPushSender({ webpush, http: transport, env });
    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 1, failed: 0, removed: 0 });
    expect(sendNotification).not.toHaveBeenCalled();
    expect(transport.urls).toEqual([SUBSCRIPTION.endpoint]);

    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0]).toMatchObject({
      method: "POST",
      url: "/fcm/send/one",
      servername: "media.example.com",
    });

    const headers = fixture.headers[0] ?? {};
    expect(headers.ttl).toBe("2419200");
    expect(headers["content-encoding"]).toBe("aes128gcm");
    expect(headers["content-type"]).toBe("application/octet-stream");
    expect(headers.urgency).toBe("normal");
    expect(headers.topic).toBeUndefined();
    expect(headers["content-length"]).toBe(String(bodies[0]?.byteLength));

    // VAPID: a JWT for the push service's own origin, and the public key.
    const authorization = headers.authorization ?? "";
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(authorization);
    expect(match).not.toBeNull();
    const claims = JSON.parse(
      Buffer.from(match?.[1]?.split(".")[1] ?? "", "base64url").toString("utf8"),
    ) as { aud?: string; sub?: string };
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.sub).toBe("mailto:test@example.com");
    expect(match?.[2]).toBe(env.vapidPublicKey);

    // Only the browser's keys open it, and inside is the contract's payload.
    const body = bodies[0] ?? Buffer.alloc(0);
    expect(JSON.parse(decrypt(body, browser.ecdh, browser.auth))).toEqual({
      topic: "cycle_ending",
      ...MESSAGE,
    });
    await fixture.allClosed();
  });

  it("maps the push service's real answers onto the row", async () => {
    for (const [status, outcome] of [
      [410, { sent: 0, failed: 1, removed: 1 }],
      [404, { sent: 0, failed: 1, removed: 1 }],
      [500, { sent: 0, failed: 1, removed: 0 }],
      [204, { sent: 1, failed: 0, removed: 0 }],
    ] as const) {
      vi.clearAllMocks();
      mocked.preferences.mockResolvedValue(preferences());
      mocked.claim.mockResolvedValue("d1");
      const browser = browserKeys();
      mocked.subscriptions.mockResolvedValue([{ ...SUBSCRIPTION, keys: browser.keys }]);

      const fixture = await startFixture(
        "127.0.0.1",
        pushService(status).handler,
        certs.media,
      );
      const sender = createPushSender({
        webpush,
        http: toFixture(fixture, withCa),
        env: vapidEnv(),
      });

      const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

      expect(result, String(status)).toEqual({ status: "attempted", ...outcome });
      expect(mocked.remove).toHaveBeenCalledTimes(outcome.removed);
      await fixture.allClosed();
    }
  });

  it("refuses a push host that resolves to a private address, with no connection", async () => {
    const { handler } = pushService(201);
    const fixture = await startFixture("127.0.0.1", handler, certs.media);
    mocked.subscriptions.mockResolvedValue([
      { ...SUBSCRIPTION, keys: browserKeys().keys },
    ]);

    // The production transport, whose policy refuses loopback: the scripted
    // lookup is the push host's name answering 127.0.0.1.
    const sender = createPushSender({
      webpush,
      http: toFixture(fixture, requestPublicHttp),
      env: vapidEnv(),
    });

    const result = await sender.sendToUser("u1", "cycle_ending", MESSAGE, "cycle:c1");

    expect(result).toEqual({ status: "attempted", sent: 0, failed: 1, removed: 0 });
    expect(fixture.accepts).toBe(0);
    expect(mocked.remove).not.toHaveBeenCalled();
    expect(mocked.mark).toHaveBeenCalledWith(
      "d1",
      "failed",
      "Push service could not be reached (private_host)",
    );
  });
});
