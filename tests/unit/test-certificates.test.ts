import { once } from "node:events";
import type { AddressInfo } from "node:net";
import tls from "node:tls";

import { afterEach, describe, expect, it } from "vitest";

import {
  createTestCertificates,
  type TestServerCertificate,
} from "../support/test-certificates";

/**
 * The minted certificates fail for the reason each test says they do.
 *
 * The transport tests only see `unreachable`, and a certificate the encoder
 * got wrong is refused too — so "refuses a certificate for another name" would
 * keep passing on a broken signature. This pins every certificate to the exact
 * verification error Node raises for it, with a raw TLS handshake and no
 * transport in between.
 */

const certs = createTestCertificates();
const servers: tls.Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function serve(served: TestServerCertificate): Promise<number> {
  const server = tls.createServer({ cert: served.cert, key: served.key }, (socket) =>
    socket.end(),
  );
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

/** The handshake's outcome against `media.example.com`: "ok" or the error code. */
async function handshake(served: TestServerCertificate, ca?: string): Promise<string> {
  const port = await serve(served);
  return new Promise((settle) => {
    const socket = tls.connect({
      host: "127.0.0.1",
      port,
      servername: "media.example.com",
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
    });
    socket.once("secureConnect", () => {
      socket.destroy();
      settle("ok");
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      settle(error.code ?? error.message);
    });
  });
}

describe("test certificates", () => {
  it("verifies the media certificate against the test authority", async () => {
    await expect(handshake(certs.media, certs.ca)).resolves.toBe("ok");
  });

  it.each([
    ["other", "ERR_TLS_CERT_ALTNAME_INVALID"],
    ["ipOnly", "ERR_TLS_CERT_ALTNAME_INVALID"],
    ["expired", "CERT_HAS_EXPIRED"],
    ["notYetValid", "CERT_NOT_YET_VALID"],
    ["selfSigned", "DEPTH_ZERO_SELF_SIGNED_CERT"],
  ] as const)("refuses %s with %s", async (name, code) => {
    await expect(handshake(certs[name], certs.ca)).resolves.toBe(code);
  });

  it("refuses the media certificate without the test authority", async () => {
    await expect(handshake(certs.media)).resolves.toBe(
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    );
  });
});
