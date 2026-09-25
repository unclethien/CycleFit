import { execFile } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createTestOnlyPublicHttp,
  requestPublicHttp,
  type PublicHttpRequest,
} from "@/server/media/public-http";
import { checkAnswers } from "@/server/media/resolvers/public-url";
import type { LookupFn } from "@/server/media/resolvers/types";

import {
  closeFixtures,
  scriptedResolver,
  startFixture,
  V4,
  V6,
  type Handler,
} from "../support/loopback-http";
import { createTestCertificates } from "../support/test-certificates";

/**
 * The pinned transport against real sockets on loopback.
 *
 * Every test here talks to a `node:http` or `node:https` server this file
 * starts, through the test-only entry point whose policy admits exactly the
 * loopback addresses it is given — never a public address, so nothing here can
 * reach the internet. The resolver is injected; the server records every
 * connection it accepts, so "refused before connecting" is a count of zero on
 * the far side, not an inference from the client.
 */

afterEach(closeFixtures);

const request = (overrides: Partial<PublicHttpRequest> = {}): PublicHttpRequest => ({
  method: "GET",
  timeoutMs: 5_000,
  maxBodyBytes: 1_024,
  ...overrides,
});

const ok: Handler = (_req, res) => {
  res.writeHead(200, { "content-type": "video/mp4" });
  res.end("clip");
};

/** Headers and a first chunk, then silence until the client gives up. */
const stalls: Handler = (_req, res) => {
  res.writeHead(200, { "content-type": "video/mp4" });
  res.write("first");
};

const loopback = createTestOnlyPublicHttp({ loopback: ["127.0.0.1", "::1"] });

/** Minted for this run and never written anywhere; see tests/support. */
const certs = createTestCertificates();

const MODULE_URL = pathToFileURL(
  fileURLToPath(new URL("../../src/server/media/public-http.ts", import.meta.url)),
).href;

/**
 * Runs `script` in a fresh Node process with only `env` (plus PATH) and
 * returns the JSON its last line prints. For behaviour a process decides at
 * startup from its environment, which an in-process test cannot change.
 */
async function runChild(script: string, env: Record<string, string>): Promise<unknown> {
  const stdout = await new Promise<string>((settle, reject) => {
    execFile(
      process.execPath,
      ["--conditions=react-server", "--input-type=module", "-e", script],
      {
        env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...env },
        timeout: 15_000,
      },
      (error, out, err) =>
        error ? reject(new Error(`${error.message}\n${err}`)) : settle(out),
    );
  });
  return JSON.parse(stdout.trim().split("\n").at(-1) ?? "null");
}

beforeAll(async () => {
  // A dual-stack loopback is a precondition of the IPv6 cases, and saying so
  // loudly beats skipping them.
  const probe = net.createServer();
  probe.listen(0, "::1");
  await once(probe, "listening").catch(() => {
    throw new Error("::1 is not available here; the IPv6 transport cases cannot run");
  });
  probe.close();
});

describe("connecting to the checked address", () => {
  it.each([
    ["127.0.0.1", V4],
    ["::1", V6],
  ] as const)(
    "connects to %s, keeps the hostname in Host, and resolves once",
    async (host, answer) => {
      const fixture = await startFixture(host, ok);
      const resolve = scriptedResolver(answer);

      const result = await loopback(
        `http://media.example.com:${fixture.port}/clips/squat.mp4?v=1`,
        request({ resolve }),
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.status).toBe(200);
      expect(result.remoteAddress).toBe(host);
      expect(result.headers.get("content-type")).toBe("video/mp4");

      const body = await result.readBody();
      expect(body.ok && Buffer.from(body.bytes).toString()).toBe("clip");

      expect(resolve.calls).toEqual(["media.example.com"]);
      expect(fixture.requests).toEqual([
        {
          method: "GET",
          url: "/clips/squat.mp4?v=1",
          host: `media.example.com:${fixture.port}`,
          remoteAddress: host,
          servername: undefined,
        },
      ]);
      await fixture.allClosed();
    },
  );

  it("answers the single-address lookup form as well as the list form", async () => {
    // With autoSelectFamily off, Node asks the lookup for one address instead
    // of all of them; the pinned lookup has to answer that shape too.
    const fixture = await startFixture("127.0.0.1", ok);
    const previous = net.getDefaultAutoSelectFamily();
    net.setDefaultAutoSelectFamily(false);

    try {
      const result = await loopback(
        `http://media.example.com:${fixture.port}/`,
        request({ resolve: scriptedResolver(V4) }),
      );
      expect(result.ok && result.remoteAddress).toBe("127.0.0.1");
      if (result.ok) result.discard();
    } finally {
      net.setDefaultAutoSelectFamily(previous);
    }
    expect(fixture.requests).toHaveLength(1);
  });

  it("replaces a caller's Host header with the URL's own", async () => {
    const fixture = await startFixture("127.0.0.1", ok);

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({
        resolve: scriptedResolver(V4),
        headers: { Host: "router.lan", accept: "video/mp4" },
      }),
    );

    if (result.ok) result.discard();
    expect(fixture.requests[0]?.host).toBe(`media.example.com:${fixture.port}`);
  });

  it("cannot be moved by an answer that changes after the check", async () => {
    // A rebinding resolver: the first answer is the fixture, the second is a
    // different address the policy would also admit. The connection stays on
    // the first answer because nothing resolves the name a second time.
    const fixture = await startFixture("127.0.0.1", ok);
    const resolve = scriptedResolver(V4, V6);

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({ resolve }),
    );

    expect(result.ok && result.remoteAddress).toBe("127.0.0.1");
    if (result.ok) await result.readBody();
    expect(resolve.calls).toHaveLength(1);
    expect(fixture.requests.map((entry) => entry.remoteAddress)).toEqual(["127.0.0.1"]);
  });

  it("sends HEAD and returns an empty body", async () => {
    const fixture = await startFixture("127.0.0.1", ok);

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({ method: "HEAD", resolve: scriptedResolver(V4) }),
    );

    expect(result.ok && result.status).toBe(200);
    if (!result.ok) return;
    expect(await result.readBody()).toEqual({ ok: true, bytes: new Uint8Array(0) });
    expect(fixture.requests[0]?.method).toBe("HEAD");
  });

  it("returns a redirect instead of following it", async () => {
    const fixture = await startFixture("127.0.0.1", (_req, res) => {
      res.writeHead(302, { location: "http://192.168.1.1/admin" });
      res.end();
    });

    const result = await loopback(
      `http://media.example.com:${fixture.port}/short`,
      request({ resolve: scriptedResolver(V4) }),
    );

    expect(result.ok && result.status).toBe(302);
    if (!result.ok) return;
    expect(result.headers.get("location")).toBe("http://192.168.1.1/admin");
    result.discard();
    expect(fixture.requests).toHaveLength(1);
    await fixture.allClosed();
  });
});

describe("refusing before a connection", () => {
  it("refuses a set that mixes an admitted and a forbidden answer", async () => {
    const fixture = await startFixture("127.0.0.1", ok);

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({
        resolve: scriptedResolver([
          { address: "127.0.0.1", family: 4 },
          { address: "192.0.2.1", family: 4 },
        ]),
      }),
    );

    expect(result).toEqual({ ok: false, reason: "private_host" });
    expect(fixture.accepts).toBe(0);
  });

  it("refuses loopback through the production entry point", async () => {
    const fixture = await startFixture("127.0.0.1", ok);

    for (const answer of [V4, V6, [{ address: "::ffff:127.0.0.1", family: 6 }]]) {
      const result = await requestPublicHttp(
        `http://media.example.com:${fixture.port}/`,
        request({ resolve: scriptedResolver(answer) }),
      );
      expect(result).toEqual({ ok: false, reason: "private_host" });
    }

    expect(fixture.accepts).toBe(0);
    expect(fixture.requests).toHaveLength(0);
  });

  it("refuses a mapped or mismatched loopback answer under the test policy too", async () => {
    const fixture = await startFixture("127.0.0.1", ok);

    for (const answer of [
      [{ address: "::ffff:127.0.0.1", family: 6 }],
      [{ address: "127.0.0.1", family: 6 }],
      [{ address: "127.0.0.2", family: 4 }],
    ]) {
      const result = await loopback(
        `http://media.example.com:${fixture.port}/`,
        request({ resolve: scriptedResolver(answer) }),
      );
      expect(result).toEqual({ ok: false, reason: "private_host" });
    }
    expect(fixture.accepts).toBe(0);
  });

  it("never admits a public address under the test policy", async () => {
    const result = await loopback(
      "http://media.example.com/",
      request({ resolve: scriptedResolver([{ address: "8.8.8.8", family: 4 }]) }),
    );
    expect(result).toEqual({ ok: false, reason: "private_host" });
  });

  it("treats an empty answer and a failed lookup as unreachable, not a crash", async () => {
    const fixture = await startFixture("127.0.0.1", ok);

    for (const resolve of [
      scriptedResolver([]),
      scriptedResolver(new Error("ENOTFOUND")),
    ]) {
      const result = await loopback(
        `http://media.example.com:${fixture.port}/`,
        request({ resolve }),
      );
      expect(result).toEqual({ ok: false, reason: "unreachable" });
    }
    expect(fixture.accepts).toBe(0);
  });

  it.each([
    ["ftp://media.example.com/clip.mp4", "not_http"],
    ["http://user:secret@media.example.com/clip.mp4", "not_http"],
    ["http://127.0.0.1/clip.mp4", "private_host"],
    ["http://[::1]/clip.mp4", "private_host"],
    ["http://localhost/clip.mp4", "private_host"],
  ])("refuses %s as %s without resolving it", async (url, reason) => {
    const resolve = scriptedResolver(V4);
    const result = await loopback(url, request({ resolve }));
    expect(result).toEqual({ ok: false, reason });
    expect(resolve.calls).toHaveLength(0);
  });
});

describe("deadlines and the body cap", () => {
  it("closes the socket when the caller aborts mid-body", async () => {
    const fixture = await startFixture("127.0.0.1", stalls);
    const controller = new AbortController();

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4), signal: controller.signal }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const body = result.readBody();
    controller.abort();

    expect(await body).toEqual({ ok: false, reason: "unreachable" });
    await fixture.allClosed();
  });

  it("closes the socket when the caller aborts before the response", async () => {
    const fixture = await startFixture("127.0.0.1", () => {});
    const controller = new AbortController();

    const pending = loopback(
      `http://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4), signal: controller.signal }),
    );
    await vi.waitFor(() => expect(fixture.requests).toHaveLength(1));
    controller.abort();

    expect(await pending).toEqual({ ok: false, reason: "unreachable" });
    await fixture.allClosed();
  });

  it("gives up at the timeout and closes the socket", async () => {
    const fixture = await startFixture("127.0.0.1", stalls);

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4), timeoutMs: 150 }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(await result.readBody()).toEqual({ ok: false, reason: "unreachable" });
    await fixture.allClosed();
  });

  it("refuses a streamed body past the cap and closes the socket", async () => {
    // No Content-Length, so only the count can catch it; the server keeps
    // writing until the client hangs up.
    const fixture = await startFixture("127.0.0.1", (_req, res) => {
      res.writeHead(200, { "content-type": "video/mp4" });
      const chunk = Buffer.alloc(512, 1);
      const pump = () => {
        while (!res.destroyed && res.write(chunk));
        if (!res.destroyed) res.once("drain", pump);
      };
      pump();
    });

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4), maxBodyBytes: 4_096 }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(await result.readBody()).toEqual({ ok: false, reason: "too_large" });
    await fixture.allClosed();
  });

  it("refuses a declared length past the cap without reading it", async () => {
    const fixture = await startFixture("127.0.0.1", (_req, res) => {
      res.writeHead(200, { "content-type": "video/mp4", "content-length": "5000" });
      res.write(Buffer.alloc(16));
    });

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4), maxBodyBytes: 4_096 }),
    );
    if (!result.ok) throw new Error(`expected a response, got ${result.reason}`);

    expect(await result.readBody()).toEqual({ ok: false, reason: "too_large" });
    await fixture.allClosed();
  });

  it("accepts a body of exactly the cap", async () => {
    const fixture = await startFixture("127.0.0.1", (_req, res) => {
      res.end(Buffer.alloc(1_024, 7));
    });

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4), maxBodyBytes: 1_024 }),
    );
    if (!result.ok) throw new Error(`expected a response, got ${result.reason}`);

    const body = await result.readBody();
    expect(body.ok && body.bytes.byteLength).toBe(1_024);
  });
});

describe("proxies and shared agents", () => {
  it("never uses a replaced global agent", async () => {
    const fixture = await startFixture("127.0.0.1", ok);
    const used: string[] = [];

    class TrapAgent extends http.Agent {
      override createConnection(): never {
        used.push("global agent");
        throw new Error("the global agent must not be used");
      }
    }

    const previousHttp = http.globalAgent;
    const previousHttps = https.globalAgent;
    http.globalAgent = new TrapAgent();
    https.globalAgent = new TrapAgent() as unknown as https.Agent;

    try {
      const result = await loopback(
        `http://media.example.com:${fixture.port}/`,
        request({ resolve: scriptedResolver(V4) }),
      );
      expect(result.ok && result.status).toBe(200);
      if (result.ok) result.discard();
    } finally {
      http.globalAgent = previousHttp;
      https.globalAgent = previousHttps;
    }

    expect(used).toEqual([]);
  });

  it("goes direct in a process where NODE_USE_ENV_PROXY routes everything else to a proxy", async () => {
    const fixture = await startFixture("127.0.0.1", ok);

    // The proxy is a trap that records what it is asked for.
    const proxied: string[] = [];
    const proxy = http.createServer((req, res) => {
      proxied.push(req.url ?? "");
      res.writeHead(502);
      res.end();
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const proxyPort = (proxy.address() as AddressInfo).port;

    // The child's own control request goes through the global agent, so it
    // proves the environment proxy is live there; the pinned request must not
    // follow it.
    const script = `
      const http = await import("node:http");
      const { createTestOnlyPublicHttp } = await import(${JSON.stringify(MODULE_URL)});
      const control = await new Promise((settle) => {
        const q = http.get("http://control.invalid/", (res) => { res.resume(); settle(res.statusCode); });
        q.on("error", (error) => settle(String(error.code)));
      });
      const send = createTestOnlyPublicHttp({ loopback: ["127.0.0.1"] });
      const result = await send("http://media.example.com:${String(fixture.port)}/", {
        method: "GET", timeoutMs: 5000, maxBodyBytes: 1024,
        resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      });
      const body = result.ok ? await result.readBody() : null;
      console.log(JSON.stringify({
        control,
        status: result.ok ? result.status : result.reason,
        body: body && body.ok ? Buffer.from(body.bytes).toString() : null,
      }));
    `;

    try {
      const outcome = await runChild(script, {
        NODE_USE_ENV_PROXY: "1",
        HTTP_PROXY: `http://127.0.0.1:${String(proxyPort)}`,
        HTTPS_PROXY: `http://127.0.0.1:${String(proxyPort)}`,
      });

      expect(outcome).toEqual({ control: 502, status: 200, body: "clip" });
      expect(proxied).toEqual(["http://control.invalid/"]);
      expect(fixture.requests).toHaveLength(1);
    } finally {
      proxy.close();
    }
  }, 20_000);
});

describe("HTTPS", () => {
  const withCa = createTestOnlyPublicHttp({
    loopback: ["127.0.0.1"],
    ca: certs.ca,
  });

  it("keeps the hostname for SNI, Host and the certificate check", async () => {
    const fixture = await startFixture("127.0.0.1", ok, certs.media);

    const result = await withCa(
      `https://media.example.com:${fixture.port}/clip.mp4`,
      request({ resolve: scriptedResolver(V4) }),
    );

    expect(result.ok && result.remoteAddress).toBe("127.0.0.1");
    if (!result.ok) return;
    const body = await result.readBody();
    expect(body.ok && Buffer.from(body.bytes).toString()).toBe("clip");
    expect(fixture.requests).toEqual([
      {
        method: "GET",
        url: "/clip.mp4",
        host: `media.example.com:${fixture.port}`,
        remoteAddress: "127.0.0.1",
        servername: "media.example.com",
      },
    ]);
  });

  it("refuses a certificate for a different name", async () => {
    const fixture = await startFixture("127.0.0.1", ok, certs.other);

    const result = await withCa(
      `https://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4) }),
    );

    expect(result).toEqual({ ok: false, reason: "unreachable" });
    expect(fixture.requests).toHaveLength(0);
  });

  it("checks the hostname, not the address it connected to", async () => {
    // Valid for 127.0.0.1 itself, and for no name: accepting it would mean
    // the check was run against the pinned number.
    const fixture = await startFixture("127.0.0.1", ok, certs.ipOnly);

    const result = await withCa(
      `https://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4) }),
    );

    expect(result).toEqual({ ok: false, reason: "unreachable" });
    expect(fixture.requests).toHaveLength(0);
  });

  it("refuses a certificate from an authority it was not given", async () => {
    const fixture = await startFixture("127.0.0.1", ok, certs.media);

    const result = await loopback(
      `https://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4) }),
    );

    expect(result).toEqual({ ok: false, reason: "unreachable" });
    expect(fixture.requests).toHaveLength(0);
  });
});

describe("createTestOnlyPublicHttp", () => {
  it("throws outside a test run", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(() => createTestOnlyPublicHttp({ loopback: ["127.0.0.1"] })).toThrow(
        /NODE_ENV=test/,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["127.0.0.2", "10.0.0.1", "8.8.8.8", "0:0:0:0:0:0:0:1"])(
    "will not admit %s",
    (address) => {
      expect(() => createTestOnlyPublicHttp({ loopback: [address] })).toThrow(
        /only admits/,
      );
    },
  );
});

describe("answers read once", () => {
  /**
   * An answer object whose `address` reads differently each time. A resolver
   * is injected code, so the transport must check and pin one reading of it,
   * and an answer that is not plain data is not one it can classify at all.
   */
  const shifting = (first: string, after: string, family: number) => {
    let reads = 0;
    return {
      get address() {
        reads += 1;
        return reads === 1 ? first : after;
      },
      family,
    };
  };

  it("refuses an answer that reads public first and loopback afterwards", async () => {
    const fixture = await startFixture("127.0.0.1", ok);

    const result = await loopback(`http://media.example.com:${fixture.port}/`, {
      ...request(),
      resolve: () => Promise.resolve([shifting("93.184.216.34", "127.0.0.1", 4)]),
    });

    expect(result).toEqual({ ok: false, reason: "private_host" });
    expect(fixture.accepts).toBe(0);
  });

  it("refuses an answer that reads admitted first and forbidden afterwards", async () => {
    // Checking the first reading and connecting to a later one is the bypass:
    // here the later reading is a mapped address the policy refuses.
    const fixture = await startFixture("127.0.0.1", ok);

    const result = await loopback(`http://media.example.com:${fixture.port}/`, {
      ...request(),
      resolve: () => Promise.resolve([shifting("127.0.0.1", "::ffff:127.0.0.1", 4)]),
    });

    expect(result).toEqual({ ok: false, reason: "private_host" });
    expect(fixture.accepts).toBe(0);
  });

  it("connects to the value it checked when a proxy answers differently later", async () => {
    const fixture = await startFixture("127.0.0.1", ok);
    let gets = 0;
    const answer = new Proxy(
      { address: "127.0.0.1", family: 4 },
      {
        get(target, key: string) {
          if (key !== "address") return target[key as keyof typeof target];
          gets += 1;
          return gets === 1 ? "127.0.0.1" : "::ffff:127.0.0.1";
        },
      },
    );

    const result = await loopback(`http://media.example.com:${fixture.port}/`, {
      ...request(),
      resolve: () => Promise.resolve([answer]),
    });

    expect(result.ok && result.remoteAddress).toBe("127.0.0.1");
    if (result.ok) result.discard();
  });
});

describe("malformed input becomes a refusal, never a throw", () => {
  it.each([
    ["a CRLF in a header value", { accept: "video/mp4\r\nx-injected: 1" }],
    ["a space in a header name", { "bad name": "1" }],
    ["a Host with a trailing space", { "Host ": "router.lan" }],
  ])("refuses %s before resolving or connecting", async (_label, headers) => {
    const fixture = await startFixture("127.0.0.1", ok);
    const resolve = scriptedResolver(V4);

    const result = await loopback(`http://media.example.com:${fixture.port}/`, {
      ...request({ resolve }),
      headers,
    });

    expect(result).toEqual({ ok: false, reason: "unreachable" });
    expect(resolve.calls).toHaveLength(0);
    expect(fixture.accepts).toBe(0);
  });

  it.each([
    ["timeoutMs", Number.NaN],
    ["timeoutMs", -1],
    ["timeoutMs", Number.POSITIVE_INFINITY],
    ["maxBodyBytes", Number.NaN],
    ["maxBodyBytes", -1],
    ["maxBodyBytes", 1.5],
  ])("refuses %s of %s before resolving", async (field, value) => {
    const fixture = await startFixture("127.0.0.1", ok);
    const resolve = scriptedResolver(V4);

    const result = await loopback(`http://media.example.com:${fixture.port}/`, {
      ...request({ resolve }),
      [field]: value,
    });

    expect(result).toEqual({ ok: false, reason: "unreachable" });
    expect(resolve.calls).toHaveLength(0);
    expect(fixture.accepts).toBe(0);
  });

  it.each([
    ["null", null, "unreachable"],
    ["an object", { address: "127.0.0.1", family: 4 }, "unreachable"],
    ["a string", "127.0.0.1", "unreachable"],
    ["a list holding null", [null], "private_host"],
    [
      "a list holding a number address",
      [{ address: 2130706433, family: 4 }],
      "private_host",
    ],
    [
      "a list holding a string family",
      [{ address: "127.0.0.1", family: "IPv4" }],
      "private_host",
    ],
  ])("refuses a resolver that returns %s", async (_label, answer, reason) => {
    const fixture = await startFixture("127.0.0.1", ok);
    // The resolver type promises a list; this is the injected code breaking it.
    const resolve = (() => Promise.resolve(answer)) as unknown as LookupFn;

    const result = await loopback(`http://media.example.com:${fixture.port}/`, {
      ...request(),
      resolve,
    });
    expect(result).toEqual({ ok: false, reason });
    expect(fixture.accepts).toBe(0);

    // The policy on its own gives the same answer as the transport.
    expect(checkAnswers(answer)).toEqual({ ok: false, reason });
  });

  it("turns a throw from the request itself into a refusal and destroys the agent", async () => {
    const destroyed = vi.spyOn(http.Agent.prototype, "destroy");
    const requestSpy = vi.spyOn(http, "request").mockImplementation(() => {
      throw new TypeError("request refused synchronously");
    });

    try {
      const result = await loopback(
        "http://media.example.com:9/",
        request({ resolve: scriptedResolver(V4) }),
      );
      expect(result).toEqual({ ok: false, reason: "unreachable" });
      expect(requestSpy).toHaveBeenCalledTimes(1);
      expect(destroyed).toHaveBeenCalled();
    } finally {
      requestSpy.mockRestore();
      destroyed.mockRestore();
    }
  });
});

describe("a body the parser rejects after the headers", () => {
  const rawServers: net.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      rawServers.splice(0).map(async (server) => {
        server.close();
        await once(server, "close");
      }),
    );
  });

  /** A raw TCP server that answers any request with exactly these bytes. */
  async function rawFixture(reply: string): Promise<{ port: number }> {
    const server = net.createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", () => socket.end(reply));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    rawServers.push(server);
    return { port: (server.address() as AddressInfo).port };
  }

  it.each([
    ["one byte past its Content-Length", "Content-Length: 10\r\n\r\n" + "y".repeat(11)],
    [
      "junk after its last chunk",
      "Transfer-Encoding: chunked\r\n\r\na\r\n" + "y".repeat(10) + "\r\n0\r\n\r\nJUNK",
    ],
  ])("is unreachable, not an empty success, with %s", async (_label, rest) => {
    const { port } = await rawFixture(`HTTP/1.1 200 OK\r\n${rest}`);

    const result = await loopback(
      `http://media.example.com:${port}/`,
      request({ resolve: scriptedResolver(V4) }),
    );
    if (!result.ok) throw new Error(`expected a response, got ${result.reason}`);

    // Read after the parser has had time to see the whole segment.
    await new Promise((settle) => setTimeout(settle, 50));
    expect(await result.readBody()).toEqual({ ok: false, reason: "unreachable" });
  });

  it("still reads a well-formed body from the same raw server", async () => {
    const { port } = await rawFixture(
      "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n" + "y".repeat(10),
    );

    const result = await loopback(
      `http://media.example.com:${port}/`,
      request({ resolve: scriptedResolver(V4) }),
    );
    if (!result.ok) throw new Error(`expected a response, got ${result.reason}`);

    await new Promise((settle) => setTimeout(settle, 50));
    const body = await result.readBody();
    expect(body.ok && Buffer.from(body.bytes).toString()).toBe("y".repeat(10));
  });
});

describe("HTTPS certificates that must be refused", () => {
  const withCa = createTestOnlyPublicHttp({ loopback: ["127.0.0.1"], ca: certs.ca });

  it.each([
    ["expired", certs.expired],
    ["not yet valid", certs.notYetValid],
    ["self-signed", certs.selfSigned],
  ])("refuses a certificate that is %s", async (_label, served) => {
    const fixture = await startFixture("127.0.0.1", ok, served);

    const result = await withCa(
      `https://media.example.com:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4) }),
    );

    expect(result).toEqual({ ok: false, reason: "unreachable" });
    expect(fixture.requests).toHaveLength(0);
  });

  it("strips a trailing dot from SNI and keeps the Host the URL gave", async () => {
    const fixture = await startFixture("127.0.0.1", ok, certs.media);

    const result = await withCa(
      `https://media.example.com.:${fixture.port}/`,
      request({ resolve: scriptedResolver(V4) }),
    );

    expect(result.ok && result.status).toBe(200);
    if (result.ok) result.discard();
    expect(fixture.requests[0]).toMatchObject({
      servername: "media.example.com",
      host: `media.example.com.:${fixture.port}`,
    });
  });

  it("keeps verifying in a process started with NODE_TLS_REJECT_UNAUTHORIZED=0", async () => {
    const servers = {
      good: await startFixture("127.0.0.1", ok, certs.media),
      wrongName: await startFixture("127.0.0.1", ok, certs.other),
      selfSigned: await startFixture("127.0.0.1", ok, certs.selfSigned),
      expired: await startFixture("127.0.0.1", ok, certs.expired),
    };

    // The child trusts the test CA for every case but `unknownCa`, which
    // reuses the good server without it.
    const script = `
      const { createTestOnlyPublicHttp } = await import(${JSON.stringify(MODULE_URL)});
      const ports = JSON.parse(process.env.FIXTURE_PORTS);
      const trusted = createTestOnlyPublicHttp({ loopback: ["127.0.0.1"], ca: process.env.TEST_CA });
      const untrusted = createTestOnlyPublicHttp({ loopback: ["127.0.0.1"] });
      const send = async (transport, port) => {
        const result = await transport("https://media.example.com:" + port + "/", {
          method: "GET", timeoutMs: 5000, maxBodyBytes: 1024,
          resolve: async () => [{ address: "127.0.0.1", family: 4 }],
        });
        if (result.ok) result.discard();
        return result.ok ? result.status : result.reason;
      };
      console.log(JSON.stringify({
        good: await send(trusted, ports.good),
        unknownCa: await send(untrusted, ports.good),
        wrongName: await send(trusted, ports.wrongName),
        selfSigned: await send(trusted, ports.selfSigned),
        expired: await send(trusted, ports.expired),
      }));
    `;

    const outcome = await runChild(script, {
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      NODE_NO_WARNINGS: "1",
      TEST_CA: certs.ca,
      FIXTURE_PORTS: JSON.stringify({
        good: servers.good.port,
        wrongName: servers.wrongName.port,
        selfSigned: servers.selfSigned.port,
        expired: servers.expired.port,
      }),
    });

    expect(outcome).toEqual({
      good: 200,
      unknownCa: "unreachable",
      wrongName: "unreachable",
      selfSigned: "unreachable",
      expired: "unreachable",
    });
  }, 20_000);
});

describe("POST with a body", () => {
  /** Answers 201 with what arrived, so the far side's bytes can be compared. */
  const echo: Handler = (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      res.writeHead(201, { "content-type": "application/octet-stream" });
      res.end(Buffer.concat(chunks));
    });
  };

  /** Every byte value, so an encoding step anywhere would show. */
  const BYTES = Uint8Array.from({ length: 512 }, (_, index) => index % 256);

  it("delivers the body byte for byte with its exact length", async () => {
    const fixture = await startFixture("127.0.0.1", echo);

    const result = await loopback(
      `http://push.example.com:${fixture.port}/send/abc`,
      request({ method: "POST", body: BYTES, resolve: scriptedResolver(V4) }),
    );

    expect(result.ok && result.status).toBe(201);
    if (!result.ok) return;
    const body = await result.readBody();
    expect(body.ok && Buffer.from(body.bytes).equals(Buffer.from(BYTES))).toBe(true);

    expect(fixture.requests.map((entry) => [entry.method, entry.url])).toEqual([
      ["POST", "/send/abc"],
    ]);
    expect(fixture.headers[0]?.["content-length"]).toBe(String(BYTES.byteLength));
    expect(fixture.headers[0]?.["transfer-encoding"]).toBeUndefined();
    await fixture.allClosed();
  });

  it("sends the body it was given, not what the caller later wrote into it", async () => {
    const fixture = await startFixture("127.0.0.1", echo);
    const body = Uint8Array.from(BYTES);

    const pending = loopback(
      `http://push.example.com:${fixture.port}/`,
      request({ method: "POST", body, resolve: scriptedResolver(V4) }),
    );
    body.fill(0);
    const result = await pending;

    if (!result.ok) throw new Error("the POST must succeed");
    const echoed = await result.readBody();
    expect(echoed.ok && Buffer.from(echoed.bytes).equals(Buffer.from(BYTES))).toBe(
      true,
    );
  });

  it("sends an empty POST with a zero length", async () => {
    const fixture = await startFixture("127.0.0.1", echo);

    const result = await loopback(
      `http://push.example.com:${fixture.port}/`,
      request({ method: "POST", resolve: scriptedResolver(V4) }),
    );

    expect(result.ok && result.status).toBe(201);
    if (result.ok) result.discard();
    expect(fixture.headers[0]?.["content-length"]).toBe("0");
  });

  it.each([
    ["Content-Length", "Transfer-Encoding"],
    ["content-length", "transfer-encoding"],
    ["CONTENT-LENGTH", "TRANSFER-ENCODING"],
  ])("replaces a caller's %s and drops its %s", async (lengthName, encodingName) => {
    const fixture = await startFixture("127.0.0.1", echo);

    const result = await loopback(
      `http://push.example.com:${fixture.port}/`,
      request({
        method: "POST",
        body: BYTES,
        resolve: scriptedResolver(V4),
        headers: { [lengthName]: "3", [encodingName]: "chunked", ttl: "60" },
      }),
    );

    if (!result.ok) throw new Error("the POST must succeed");
    const echoed = await result.readBody();
    expect(echoed.ok && echoed.bytes.byteLength).toBe(BYTES.byteLength);
    expect(fixture.headers[0]?.["content-length"]).toBe(String(BYTES.byteLength));
    expect(fixture.headers[0]?.["transfer-encoding"]).toBeUndefined();
    // Every other header the caller named still goes out.
    expect(fixture.headers[0]?.ttl).toBe("60");
  });

  it("drops a caller's framing headers on a GET too", async () => {
    const fixture = await startFixture("127.0.0.1", ok);

    const result = await loopback(
      `http://media.example.com:${fixture.port}/`,
      request({
        resolve: scriptedResolver(V4),
        headers: { "Content-Length": "5", "Transfer-Encoding": "chunked" },
      }),
    );

    expect(result.ok && result.status).toBe(200);
    if (result.ok) result.discard();
    expect(fixture.headers[0]?.["content-length"]).toBeUndefined();
    expect(fixture.headers[0]?.["transfer-encoding"]).toBeUndefined();
  });

  it.each([
    ["a body on GET", { method: "GET", body: BYTES }],
    ["a body on HEAD", { method: "HEAD", body: BYTES }],
    ["a string body", { method: "POST", body: "text" }],
    ["an array body", { method: "POST", body: [1, 2, 3] }],
    ["a null body", { method: "POST", body: null }],
  ])("refuses %s without resolving or connecting", async (_label, overrides) => {
    const fixture = await startFixture("127.0.0.1", echo);
    const resolve = scriptedResolver(V4);

    const result = await loopback(`http://push.example.com:${fixture.port}/`, {
      ...request({ resolve }),
      ...(overrides as unknown as Partial<PublicHttpRequest>),
    });

    expect(result).toEqual({ ok: false, reason: "unreachable" });
    expect(resolve.calls).toHaveLength(0);
    expect(fixture.accepts).toBe(0);
    expect(fixture.requests).toHaveLength(0);
  });

  it("refuses a POST to a private answer before any connection", async () => {
    const fixture = await startFixture("127.0.0.1", echo);

    for (const answer of [V4, V6, [{ address: "10.0.0.5", family: 4 }]]) {
      const result = await requestPublicHttp(
        `http://push.example.com:${fixture.port}/`,
        request({ method: "POST", body: BYTES, resolve: scriptedResolver(answer) }),
      );
      expect(result).toEqual({ ok: false, reason: "private_host" });
    }

    expect(fixture.accepts).toBe(0);
  });

  it("posts over TLS with the test authority, keeping the name for SNI", async () => {
    const fixture = await startFixture("127.0.0.1", echo, certs.media);
    const withCa = createTestOnlyPublicHttp({ loopback: ["127.0.0.1"], ca: certs.ca });

    const result = await withCa(
      `https://media.example.com:${fixture.port}/send`,
      request({ method: "POST", body: BYTES, resolve: scriptedResolver(V4) }),
    );

    expect(result.ok && result.status).toBe(201);
    if (!result.ok) return;
    const echoed = await result.readBody();
    expect(echoed.ok && Buffer.from(echoed.bytes).equals(Buffer.from(BYTES))).toBe(
      true,
    );
    expect(fixture.requests[0]).toMatchObject({
      method: "POST",
      servername: "media.example.com",
    });
  });
});
