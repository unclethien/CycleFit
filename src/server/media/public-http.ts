import { ADDRCONFIG } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import http, {
  validateHeaderName,
  validateHeaderValue,
  type ClientRequest,
  type IncomingMessage,
} from "node:http";
import https from "node:https";
import { SocketAddress, type LookupFunction, type Socket } from "node:net";
import { checkServerIdentity } from "node:tls";
import { isUint8Array } from "node:util/types";

import { declaredLengthExceeds } from "../http/bounded-body.ts";
import {
  checkAnswers,
  isPublicAddress,
  parsePublicHttpUrl,
} from "./resolvers/public-url.ts";
import type { LookupFn } from "./resolvers/types.ts";

/**
 * One outbound HTTP or HTTPS exchange with a host the user named, connected
 * only to an address that passed the address policy.
 *
 * Checking a name and then handing the URL to `fetch` leaves a gap: fetch
 * resolves the name again, and a server that answers the second lookup
 * differently (DNS rebinding) gets the connection the first answer was refused
 * for. So this resolves once, checks every answer, and gives the socket a
 * `lookup` that can only return those checked answers — there is no second
 * lookup to win. The URL keeps its hostname, so `Host`, TLS SNI and the
 * certificate check all still use the name, never the number.
 *
 * Deliberately narrow:
 *
 * - One request per call. Redirects are returned, not followed; the caller
 *   validates the `Location` and calls again, which re-runs every check.
 * - A fresh agent per request, never the global one, so a keep-alive socket
 *   cannot be reused across hosts and `NODE_USE_ENV_PROXY` or a replaced
 *   global agent cannot route the request through a proxy — which would move
 *   the DNS lookup to the proxy and undo the pinning.
 * - One deadline for the whole exchange, body included; the caller's signal
 *   and the timeout both destroy the socket.
 * - The body is read with a byte cap and the socket destroyed at the first
 *   chunk past it.
 * - Certificate verification is pinned on in the options, so neither
 *   `NODE_TLS_REJECT_UNAUTHORIZED=0` nor a default elsewhere can turn it off.
 *   The process trust store (`NODE_EXTRA_CA_CERTS`) still applies; that is
 *   the operator's to set.
 *
 * Refusals use the resolver vocabulary: `not_http` for a URL shape it will not
 * touch, `private_host` for an address the policy refuses, `unreachable` for
 * everything the network did — a failed lookup, a reset, a timeout, an abort.
 * Malformed input — a header Node would refuse to send, a limit that is not a
 * whole number, a resolver answer that is not a list, a body on a method that
 * carries none — is a refusal too, never a rejected promise.
 */

export type PublicHttpRefusal = {
  ok: false;
  reason: "not_http" | "private_host" | "unreachable";
};

export type PublicHttpBody =
  { ok: true; bytes: Uint8Array } | { ok: false; reason: "too_large" | "unreachable" };

export type PublicHttpResponse = {
  ok: true;
  status: number;
  headers: Headers;
  /** The checked address the socket connected to. */
  remoteAddress: string;
  /**
   * The body, at most `maxBodyBytes` of it. Readable once. A declared length
   * past the cap is refused even on a HEAD, so a HEAD, a 204, a 304 or a
   * redirect should be `discard`ed rather than read.
   */
  readBody(): Promise<PublicHttpBody>;
  /** Closes the connection without reading the body. */
  discard(): void;
};

export type PublicHttpRequest = {
  method: "HEAD" | "GET" | "POST";
  /**
   * POST only, copied once when the call starts and sent with its exact
   * `Content-Length`. A body on HEAD or GET, or one that is not a
   * `Uint8Array`, is refused before anything is resolved.
   */
  body?: Uint8Array;
  /** Covers the lookup, the connection, the headers and the body. Whole ms. */
  timeoutMs: number;
  /** A whole number of bytes. */
  maxBodyBytes: number;
  signal?: AbortSignal;
  /** `Host` is always the URL's own; a caller's is replaced. */
  headers?: Readonly<Record<string, string>>;
  /** Every address behind a name. Defaults to `dns.lookup` with `all: true`. */
  resolve?: LookupFn;
};

export type PublicHttpResult = PublicHttpResponse | PublicHttpRefusal;

type AddressPolicy = (address: string, family: number) => boolean;
type Pinned = { address: string; family: 4 | 6 };

/**
 * Every address behind a name, in the order the system resolver gives them,
 * without families this host has no address in (`ADDRCONFIG`). The default
 * `resolve`, exported so the resolvers can use the same one.
 */
export const resolveAllAddresses: LookupFn = (hostname) =>
  dnsLookup(hostname, { all: true, order: "verbatim", hints: ADDRCONFIG });

/**
 * The production entry point. It takes no policy: the only addresses it will
 * connect to are the ones `isPublicAddress` allows.
 */
export function requestPublicHttp(
  url: URL | string,
  request: PublicHttpRequest,
): Promise<PublicHttpResult> {
  return exchange(url, request, isPublicAddress, undefined);
}

const TEST_LOOPBACK = new Set(["127.0.0.1", "::1"]);

/**
 * A `requestPublicHttp` for tests that talk to a fixture server on loopback.
 *
 * Its policy admits exactly the loopback addresses listed and nothing else —
 * not even a public address, so a test can never reach the internet through
 * it — and `ca` adds a test certificate authority. It throws outside a test
 * run, so it cannot be wired into the app by mistake.
 */
export function createTestOnlyPublicHttp(seam: {
  loopback: readonly string[];
  ca?: string;
}): typeof requestPublicHttp {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("createTestOnlyPublicHttp is only available under NODE_ENV=test.");
  }

  const admitted = new Set<string>();
  for (const address of seam.loopback) {
    if (!TEST_LOOPBACK.has(address)) {
      throw new Error(`The test policy only admits 127.0.0.1 and ::1, not ${address}.`);
    }
    admitted.add(address);
  }

  const policy: AddressPolicy = (address, family) =>
    admitted.has(address) && (address === "::1" ? family === 6 : family === 4);

  return (url, request) => exchange(url, request, policy, seam.ca);
}

const refuse = (reason: PublicHttpRefusal["reason"]): PublicHttpRefusal => ({
  ok: false,
  reason,
});

async function exchange(
  input: URL | string,
  request: PublicHttpRequest,
  policy: AddressPolicy,
  ca: string | undefined,
): Promise<PublicHttpResult> {
  // Copied before the first await, so a caller writing into its buffer while
  // the lookup runs cannot change what is sent or make it disagree with the
  // length declared for it.
  const body = requestBody(request);
  if (body === null) return refuse("unreachable");

  const checked = parsePublicHttpUrl(input.toString());
  if (!checked.ok) return refuse(checked.reason);
  const url = checked.url;

  const headers = requestHeaders(request.headers, url, body);
  if (headers === null) return refuse("unreachable");
  if (!Number.isInteger(request.timeoutMs) || request.timeoutMs <= 0) {
    return refuse("unreachable");
  }
  // A cap that is not a whole number would compare false against every chunk
  // and let the body through uncounted.
  if (!Number.isSafeInteger(request.maxBodyBytes) || request.maxBodyBytes < 0) {
    return refuse("unreachable");
  }

  let deadline: AbortSignal;
  try {
    const timeout = AbortSignal.timeout(request.timeoutMs);
    deadline = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  } catch {
    return refuse("unreachable");
  }
  if (deadline.aborted) return refuse("unreachable");

  const answers = await resolveBefore(
    deadline,
    url.hostname,
    request.resolve ?? resolveAllAddresses,
  );
  if (answers === null) return refuse("unreachable");

  // Read once, checked, and pinned as the very values that were checked.
  const pinned = checkAnswers(answers, policy);
  if (!pinned.ok) return refuse(pinned.reason);

  return connect(url, request, headers, body, pinned.addresses, deadline, ca);
}

/**
 * What a POST sends, copied: an empty body when it has none, `undefined` for
 * HEAD and GET, and null for a body this will not send — on a method that
 * carries none, or anything that is not a `Uint8Array`. A getter that throws
 * is a refusal too.
 */
function requestBody(request: PublicHttpRequest): Uint8Array | undefined | null {
  try {
    const given: unknown = request.body;
    if (request.method !== "POST") return given === undefined ? undefined : null;
    if (given === undefined) return new Uint8Array(0);
    return isUint8Array(given) ? Uint8Array.from(given) : null;
  } catch {
    return null;
  }
}

/** Framing is the transport's to state, from the body it actually sends. */
const FRAMING_HEADERS = new Set(["host", "content-length", "transfer-encoding"]);

/**
 * The caller's headers as Node would send them, or null when Node would
 * refuse one: a name that is not a token or a value with a line break. `Host`
 * is always the URL's own; a caller's `Content-Length` and `Transfer-Encoding`
 * are dropped in any casing, and a POST declares the length of its body.
 */
function requestHeaders(
  given: Readonly<Record<string, string>> | undefined,
  url: URL,
  body: Uint8Array | undefined,
): Record<string, string> | null {
  const headers: Record<string, string> = {};

  try {
    for (const [name, value] of Object.entries(given ?? {})) {
      validateHeaderName(name);
      validateHeaderValue(name, value);
      if (!FRAMING_HEADERS.has(name.toLowerCase())) headers[name] = value;
    }
  } catch {
    return null;
  }

  headers.host = url.host;
  if (body !== undefined) headers["content-length"] = String(body.byteLength);
  return headers;
}

/** The resolver's answer, or null when it fails or the deadline passes first. */
async function resolveBefore(
  deadline: AbortSignal,
  hostname: string,
  resolve: LookupFn,
): Promise<unknown> {
  let onAbort = () => {};
  const aborted = new Promise<null>((settle) => {
    onAbort = () => settle(null);
    deadline.addEventListener("abort", onAbort, { once: true });
  });

  try {
    return await Promise.race([resolve(hostname), aborted]);
  } catch {
    return null;
  } finally {
    deadline.removeEventListener("abort", onAbort);
  }
}

/**
 * The socket's lookup: the checked answers and nothing else.
 *
 * Node calls it in two shapes — with `all: true` when it may try several
 * addresses (the default since `autoSelectFamily`), and without it when it
 * wants one — and both are answered. An empty list is never passed back,
 * because `node:net` crashes the process on one; a family with no checked
 * answer is an error instead. Answered on the next tick, as `dns.lookup` is.
 */
function pinnedLookup(pinned: readonly Pinned[]): LookupFunction {
  return (hostname, options, callback) => {
    const wanted =
      options.family === 4 || options.family === "IPv4"
        ? 4
        : options.family === 6 || options.family === "IPv6"
          ? 6
          : 0;
    const candidates =
      wanted === 0 ? pinned : pinned.filter((entry) => entry.family === wanted);
    const first = candidates[0];

    if (first === undefined) {
      const error: NodeJS.ErrnoException = new Error(
        `No checked address for ${hostname}.`,
      );
      error.code = "ENOTFOUND";
      process.nextTick(callback, error, "", 0);
      return;
    }

    if (options.all === true) {
      process.nextTick(
        callback,
        null,
        candidates.map((entry) => ({ address: entry.address, family: entry.family })),
      );
      return;
    }

    process.nextTick(callback, null, first.address, first.family);
  };
}

/**
 * Whether the socket is connected to one of the checked addresses. Compared
 * in canonical form, since a resolver may spell an address differently from
 * how the socket reports it; anything that will not parse is not a match.
 */
function peerIsPinned(socket: Socket, pinned: ReadonlySet<string>): boolean {
  const address = socket.remoteAddress;
  if (address === undefined) return false;

  try {
    const family = socket.remoteFamily === "IPv6" ? "ipv6" : "ipv4";
    return pinned.has(new SocketAddress({ address, family }).address);
  } catch {
    return false;
  }
}

function connect(
  url: URL,
  request: PublicHttpRequest,
  headers: Record<string, string>,
  body: Uint8Array | undefined,
  pinned: readonly Pinned[],
  deadline: AbortSignal,
  ca: string | undefined,
): Promise<PublicHttpResult> {
  const pinnedPeers = new Set(
    pinned.map(
      (entry) =>
        new SocketAddress({
          address: entry.address,
          family: entry.family === 6 ? "ipv6" : "ipv4",
        }).address,
    ),
  );
  const secure = url.protocol === "https:";

  // A dedicated agent, built from the class rather than from the global
  // agent, so neither a replaced `globalAgent` nor an environment proxy is in
  // the path; destroyed with the exchange.
  const agent = secure
    ? new https.Agent({
        keepAlive: false,
        rejectUnauthorized: true,
        ...(ca === undefined ? {} : { ca }),
      })
    : new http.Agent({ keepAlive: false });

  const options: https.RequestOptions = {
    agent,
    method: request.method,
    hostname: url.hostname,
    port: url.port === "" ? (secure ? 443 : 80) : Number(url.port),
    path: `${url.pathname}${url.search}`,
    headers,
    lookup: pinnedLookup(pinned),
    // SNI never carries the trailing dot of a fully qualified name (RFC 6066);
    // `Host` keeps the URL's spelling. Verification is pinned on here as well
    // as on the agent, whichever of the two Node reads.
    ...(secure
      ? {
          servername: url.hostname.replace(/\.+$/, ""),
          rejectUnauthorized: true,
          checkServerIdentity,
        }
      : {}),
  };

  return new Promise<PublicHttpResult>((settle) => {
    let settled = false;
    // Set by any failure, including one after the response was handed over —
    // a parse error on bytes past the end of the body, a reset, the deadline —
    // so a later `readBody` cannot mistake a destroyed stream for a body.
    let broken = false;
    let response: IncomingMessage | null = null;
    // Filled in once `http.request` has returned; a throw from it leaves it empty.
    const pending: { req?: ClientRequest } = {};

    const release = () => {
      deadline.removeEventListener("abort", onAbort);
      response?.destroy();
      pending.req?.destroy();
      agent.destroy();
    };
    const fail = (reason: PublicHttpRefusal["reason"]) => {
      broken = true;
      release();
      if (settled) return;
      settled = true;
      settle(refuse(reason));
    };
    const onAbort = () => {
      fail("unreachable");
    };

    const onResponse = (res: IncomingMessage) => {
      response = res;
      if (settled) {
        release();
        return;
      }
      if (!peerIsPinned(res.socket, pinnedPeers)) {
        fail("private_host");
        return;
      }

      let responseHeaders: Headers;
      try {
        responseHeaders = new Headers();
        const raw = res.rawHeaders;
        for (let index = 0; index + 1 < raw.length; index += 2) {
          responseHeaders.append(raw[index] ?? "", raw[index + 1] ?? "");
        }
      } catch {
        fail("unreachable");
        return;
      }

      settled = true;
      settle({
        ok: true,
        status: res.statusCode ?? 0,
        headers: responseHeaders,
        remoteAddress: res.socket.remoteAddress ?? "",
        readBody: readableOnce(() =>
          readCapped(res, responseHeaders, request.maxBodyBytes, {
            broken: () => broken || deadline.aborted,
            release,
          }),
        ),
        discard: release,
      });
    };

    // `http.request` throws on options it will not send; that is a refusal,
    // and `fail` still destroys the agent built for it.
    let sent: ClientRequest;
    try {
      sent = (secure ? https : http).request(options, onResponse);
    } catch {
      fail("unreachable");
      return;
    }
    pending.req = sent;

    // Belt and braces: the lookup can only answer checked addresses, and the
    // peer is compared again the moment the socket connects and before the
    // response is handed over; a mismatch abandons the exchange.
    sent.on("socket", (socket) => {
      socket.once("connect", () => {
        if (!peerIsPinned(socket, pinnedPeers)) fail("private_host");
      });
    });

    sent.on("error", () => {
      fail("unreachable");
    });

    if (deadline.aborted) {
      fail("unreachable");
      return;
    }
    deadline.addEventListener("abort", onAbort, { once: true });
    // A write Node refuses outright is a refusal, like a throw from `request`.
    try {
      if (body === undefined) sent.end();
      else sent.end(body);
    } catch {
      fail("unreachable");
    }
  });
}

function readableOnce(
  read: () => Promise<PublicHttpBody>,
): () => Promise<PublicHttpBody> {
  let used = false;
  return () => {
    if (used) return Promise.resolve({ ok: false, reason: "unreachable" });
    used = true;
    return read();
  };
}

/**
 * The body, counted as it arrives.
 *
 * A declared length past the cap is refused without reading a byte, and a
 * body that declares less is still counted, because the header is the server's
 * word. The chunk that crosses the cap is never kept; the socket is destroyed
 * there so the rest never arrives. An exchange that broke at any point — before
 * this was called or while it read — is `unreachable` whatever the stream
 * yielded, because a destroyed stream ends like a finished one. Whatever
 * happens, the connection is released when this returns.
 */
async function readCapped(
  res: IncomingMessage,
  headers: Headers,
  maxBytes: number,
  exchange: { broken: () => boolean; release: () => void },
): Promise<PublicHttpBody> {
  try {
    if (exchange.broken()) return { ok: false, reason: "unreachable" };
    if (declaredLengthExceeds(headers, maxBytes))
      return { ok: false, reason: "too_large" };

    const chunks: Uint8Array[] = [];
    let total = 0;

    for await (const chunk of res as AsyncIterable<Buffer>) {
      if (chunk.byteLength > maxBytes - total)
        return { ok: false, reason: "too_large" };
      total += chunk.byteLength;
      chunks.push(chunk);
    }

    // Judged before the release below, which destroys the request itself.
    if (exchange.broken() || !res.complete) return { ok: false, reason: "unreachable" };

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, bytes };
  } catch {
    return { ok: false, reason: "unreachable" };
  } finally {
    exchange.release();
  }
}
