import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { type AddressInfo, type Socket } from "node:net";

import type { LookupFn } from "@/server/media/resolvers/types";

/**
 * HTTP and HTTPS fixture servers on loopback, for the tests that open real
 * sockets through the pinned transport.
 *
 * Each server records every connection it accepts and every one that closes,
 * so "refused before connecting" is a count of zero on the far side and
 * "closed the connection" is a close the server saw, not an inference from the
 * client. Call `closeFixtures` after each test.
 */

export type Recorded = {
  method: string;
  url: string;
  host: string | undefined;
  remoteAddress: string | undefined;
  servername: string | false | undefined;
};

export type Fixture = {
  port: number;
  /** Raw TCP accepts, counted before any TLS handshake. */
  readonly accepts: number;
  /** Accepted sockets that have since closed. */
  readonly closes: number;
  requests: Recorded[];
  /** Every request's headers, in the order `requests` holds them. */
  headers: http.IncomingHttpHeaders[];
  /** Resolves once every accepted socket has closed. */
  allClosed(): Promise<void>;
  close(): Promise<void>;
};

export type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

const fixtures: Fixture[] = [];

/** `port` 0 picks a free one; a taken port rejects, as `listen` does. */
export async function startFixture(
  host: "127.0.0.1" | "::1",
  handler: Handler,
  tls?: { cert: string; key: string },
  port = 0,
): Promise<Fixture> {
  const sockets = new Set<Socket>();
  const requests: Recorded[] = [];
  const headers: http.IncomingHttpHeaders[] = [];
  let accepts = 0;
  let closes = 0;

  const onRequest: Handler = (req, res) => {
    const socket = req.socket as Socket & { servername?: string | false };
    requests.push({
      method: req.method ?? "",
      url: req.url ?? "",
      host: req.headers.host,
      remoteAddress: socket.remoteAddress,
      servername: socket.servername,
    });
    headers.push(req.headers);
    handler(req, res);
  };

  const server = tls
    ? https.createServer(tls, onRequest)
    : http.createServer(onRequest);

  // The raw TCP accept, before any TLS: a refusal must leave this at zero.
  server.on("connection", (socket: Socket) => {
    accepts += 1;
    sockets.add(socket);
    socket.on("close", () => {
      closes += 1;
      sockets.delete(socket);
    });
  });
  // A failed handshake is an expected outcome in the certificate tests.
  server.on("tlsClientError", () => {});

  server.listen(port, host);
  await once(server, "listening");

  const fixture: Fixture = {
    port: (server.address() as AddressInfo).port,
    get accepts() {
      return accepts;
    },
    get closes() {
      return closes;
    },
    requests,
    headers,
    allClosed: async () => {
      const deadline = Date.now() + 2_000;
      while (sockets.size > 0) {
        if (Date.now() > deadline) throw new Error("a fixture socket stayed open");
        await new Promise((settle) => setTimeout(settle, 10));
      }
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, "close");
    },
  };
  fixtures.push(fixture);
  return fixture;
}

export async function closeFixtures(): Promise<void> {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.close()));
}

type Answer = readonly { address: string; family: number }[];

/** A resolver that records each call and answers from a script. */
export function scriptedResolver(
  ...answers: (Answer | Error)[]
): LookupFn & { calls: string[] } {
  const calls: string[] = [];
  const resolve = (hostname: string) => {
    calls.push(hostname);
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (answer === undefined) return Promise.reject(new Error("no answer scripted"));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return Object.assign(resolve, { calls });
}

export const V4: Answer = [{ address: "127.0.0.1", family: 4 }];
export const V6: Answer = [{ address: "::1", family: 6 }];
