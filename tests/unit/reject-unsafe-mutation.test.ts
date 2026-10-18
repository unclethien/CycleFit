import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The cross-site write check that rides on every limited handler.
 *
 * The session cookie is SameSite=Lax, which a sibling subdomain or a forged
 * form post can still ride on. A write must say it is same-origin, carry an
 * Origin that is the app's own or one the operator named, and send a body the
 * API reads. Reads are never touched, and a request with none of the browser
 * headers (the offline replay, a script) is judged on its body type alone.
 */

const stubs = vi.hoisted(() => ({
  env: {
    APP_URL: "https://cyclefit.example.com",
    ALLOWED_ORIGINS: [] as string[],
    TRUSTED_PROXY_HOPS: 1,
  },
}));

vi.mock("@/server/env", () => ({ env: stubs.env }));

const { enforceRateLimit, rejectUnsafeMutation } =
  await import("@/server/http/request");
const { resetRateLimits } = await import("@/server/http/rate-limit");

const URL_ = "https://cyclefit.example.com/api/anything";

function write(
  headers: Record<string, string> = {},
  options: { method?: string; body?: string | null } = {},
): Request {
  const body = options.body === undefined ? "{}" : options.body;
  // A real request declares its length on the wire; a Request built in a test
  // from a string does not, so say it the way a server would see it.
  const declared =
    body === null
      ? {}
      : { "content-length": String(new TextEncoder().encode(body).length) };
  return new Request(URL_, {
    method: options.method ?? "POST",
    headers: { ...declared, ...headers },
    ...(body === null ? {} : { body }),
  });
}

const JSON_HEADERS = { "content-type": "application/json" };

beforeEach(() => {
  stubs.env.ALLOWED_ORIGINS = [];
  resetRateLimits();
});

describe("rejectUnsafeMutation", () => {
  it("lets a same-origin JSON write through", async () => {
    const response = rejectUnsafeMutation(
      write({
        ...JSON_HEADERS,
        origin: "https://cyclefit.example.com",
        "sec-fetch-site": "same-origin",
      }),
    );

    expect(response).toBeNull();
  });

  it("lets a write with no browser headers through, on a JSON body", () => {
    expect(rejectUnsafeMutation(write(JSON_HEADERS))).toBeNull();
  });

  it("accepts a JSON content type with a charset", () => {
    expect(
      rejectUnsafeMutation(
        write({ "content-type": "application/json; charset=utf-8" }),
      ),
    ).toBeNull();
  });

  it("accepts multipart for the upload routes", () => {
    expect(
      rejectUnsafeMutation(
        write({ "content-type": "multipart/form-data; boundary=xyz" }),
      ),
    ).toBeNull();
  });

  it("refuses a cross-site write", async () => {
    const response = rejectUnsafeMutation(
      write({ ...JSON_HEADERS, "sec-fetch-site": "cross-site" }),
    );

    expect(response?.status).toBe(403);
  });

  it("refuses a same-site write from a sibling subdomain", () => {
    const response = rejectUnsafeMutation(
      write({ ...JSON_HEADERS, "sec-fetch-site": "same-site" }),
    );

    expect(response?.status).toBe(403);
  });

  it("allows a browser-initiated navigation marker of none", () => {
    expect(
      rejectUnsafeMutation(write({ ...JSON_HEADERS, "sec-fetch-site": "none" })),
    ).toBeNull();
  });

  it("refuses a foreign Origin", () => {
    const response = rejectUnsafeMutation(
      write({ ...JSON_HEADERS, origin: "https://evil.example.net" }),
    );

    expect(response?.status).toBe(403);
  });

  it("refuses the opaque Origin a sandboxed page sends", () => {
    expect(
      rejectUnsafeMutation(write({ ...JSON_HEADERS, origin: "null" }))?.status,
    ).toBe(403);
  });

  it("accepts an Origin the operator named", () => {
    stubs.env.ALLOWED_ORIGINS = ["http://192.168.1.20:3000"];

    expect(
      rejectUnsafeMutation(
        write({ ...JSON_HEADERS, origin: "http://192.168.1.20:3000" }),
      ),
    ).toBeNull();
  });

  it("does not treat a prefix of an allowed origin as allowed", () => {
    expect(
      rejectUnsafeMutation(
        write({ ...JSON_HEADERS, origin: "https://cyclefit.example.com.evil.net" }),
      )?.status,
    ).toBe(403);
  });

  it("refuses the body types a cross-site form can send", async () => {
    for (const type of [
      "text/plain",
      "application/x-www-form-urlencoded",
      "text/plain;charset=UTF-8",
    ]) {
      const response = rejectUnsafeMutation(write({ "content-type": type }));

      expect(response?.status).toBe(415);
    }
  });

  it("refuses a body with no content type", () => {
    expect(rejectUnsafeMutation(write({}))?.status).toBe(415);
  });

  it("does not ask a bodiless write for a content type", () => {
    for (const method of ["POST", "DELETE", "PUT"]) {
      expect(rejectUnsafeMutation(write({}, { method, body: null }))).toBeNull();
    }
  });

  it("does not mistake the empty stream a runtime hands every request for a body", () => {
    // A bodiless DELETE reaches a handler with a non-null stream and neither a
    // length nor a transfer encoding; asking it for a content type would refuse
    // every delete the app sends.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const init: RequestInit & { duplex: "half" } = {
      method: "DELETE",
      body: stream,
      duplex: "half",
    };

    expect(rejectUnsafeMutation(new Request(URL_, init))).toBeNull();
  });

  it("treats a declared zero length as no body", () => {
    expect(
      rejectUnsafeMutation(
        write({ "content-length": "0" }, { method: "DELETE", body: null }),
      ),
    ).toBeNull();
  });

  it("passes a chunked bodiless write that names no type, whatever the method", () => {
    // A tunnel may forward a bodiless POST or DELETE with `Transfer-Encoding:
    // chunked` and an empty stream; framing alone is not a declared body.
    for (const method of ["POST", "DELETE", "PUT", "PATCH"]) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      });
      const init: RequestInit & { duplex: "half" } = {
        method,
        headers: { "transfer-encoding": "chunked" },
        body: stream,
        duplex: "half",
      };

      expect(rejectUnsafeMutation(new Request(URL_, init))).toBeNull();
    }
  });

  it("passes a chunked empty write that names JSON", () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: { "transfer-encoding": "chunked", ...JSON_HEADERS },
      body: stream,
      duplex: "half",
    };

    expect(rejectUnsafeMutation(new Request(URL_, init))).toBeNull();
  });

  it("refuses a declared type that is not accepted, even with no body", () => {
    for (const method of ["POST", "DELETE"]) {
      const response = rejectUnsafeMutation(
        write({ "content-type": "text/plain" }, { method, body: null }),
      );

      expect(response?.status).toBe(415);
    }
  });

  it("refuses a positive length that names no type", () => {
    const request = new Request(URL_, {
      method: "POST",
      headers: { "content-length": "12" },
    });

    expect(rejectUnsafeMutation(request)?.status).toBe(415);
  });

  it("still refuses a chunked body of the wrong type", () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("a=b"));
        controller.close();
      },
    });
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "transfer-encoding": "chunked",
      },
      body: stream,
      duplex: "half",
    };

    expect(rejectUnsafeMutation(new Request(URL_, init))?.status).toBe(415);
  });

  it("never judges a read", () => {
    const read = new Request(URL_, {
      method: "GET",
      headers: { origin: "https://evil.example.net", "sec-fetch-site": "cross-site" },
    });

    expect(rejectUnsafeMutation(read)).toBeNull();
  });
});

describe("enforceRateLimit", () => {
  it("refuses a forged write before it spends any budget", async () => {
    const forged = write({ ...JSON_HEADERS, "sec-fetch-site": "cross-site" });

    const response = enforceRateLimit(forged, "scope", { limit: 1, windowMs: 60_000 });

    expect(response?.status).toBe(403);
    // The refusal consumed nothing, so a real request still has its one slot.
    const real = write(JSON_HEADERS);
    expect(enforceRateLimit(real, "scope", { limit: 1, windowMs: 60_000 })).toBeNull();
  });

  it("still limits an honest caller", () => {
    const rule = { limit: 2, windowMs: 60_000 };
    const headers = { ...JSON_HEADERS, "x-forwarded-for": "203.0.113.5" };

    expect(enforceRateLimit(write(headers), "scope", rule)).toBeNull();
    expect(enforceRateLimit(write(headers), "scope", rule)).toBeNull();
    expect(enforceRateLimit(write(headers), "scope", rule)?.status).toBe(429);
  });
});
