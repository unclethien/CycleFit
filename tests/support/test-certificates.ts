import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { isIPv4 } from "node:net";

/**
 * Certificates for the HTTPS tests, minted in memory on every run.
 *
 * No key is ever written to the repository: each run generates a fresh P-256
 * certificate authority and the server certificates it signs, and they live
 * only as long as the test process. `node:crypto` makes keys and signatures but
 * cannot build an X.509 certificate, so this is the smallest DER encoder that
 * produces what the tests need — version 3, one common name, a validity
 * window, and the basicConstraints, keyUsage, extendedKeyUsage and
 * subjectAltName extensions. Nothing here is general-purpose; a mistake shows
 * up as a failed handshake, never as a silent pass.
 */

export type TestServerCertificate = { cert: string; key: string };

export type TestCertificates = {
  /** The authority every certificate below except `selfSigned` chains to. */
  ca: string;
  /** Valid for the DNS name media.example.com only. */
  media: TestServerCertificate;
  /** Valid for the DNS name other.example.com only. */
  other: TestServerCertificate;
  /** Valid for the address 127.0.0.1 and for no name. */
  ipOnly: TestServerCertificate;
  /** media.example.com, but its validity ended yesterday. */
  expired: TestServerCertificate;
  /** media.example.com, but its validity starts tomorrow. */
  notYetValid: TestServerCertificate;
  /** media.example.com, signed by its own key rather than the authority. */
  selfSigned: TestServerCertificate;
};

// --- DER ---------------------------------------------------------------------

function length(size: number): Buffer {
  if (size < 0x80) return Buffer.from([size]);
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (tag: number, ...content: Buffer[]): Buffer => {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};

const sequence = (...items: Buffer[]) => tlv(0x30, ...items);
const set = (...items: Buffer[]) => tlv(0x31, ...items);
const octetString = (bytes: Buffer) => tlv(0x04, bytes);
const utf8String = (text: string) => tlv(0x0c, Buffer.from(text, "utf8"));
const explicit = (tag: number, item: Buffer) => tlv(0xa0 | tag, item);
const bitString = (bytes: Buffer, unusedBits = 0) =>
  tlv(0x03, Buffer.from([unusedBits]), bytes);
const boolean = (value: boolean) => tlv(0x01, Buffer.from([value ? 0xff : 0x00]));

/** A non-negative INTEGER: a leading zero keeps a high first bit positive. */
function integer(bytes: Buffer): Buffer {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
  const trimmed = bytes.subarray(start);
  const positive =
    (trimmed[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed;
  return tlv(0x02, positive);
}

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const arc of rest) {
    const groups = [arc & 0x7f];
    for (let value = arc >>> 7; value > 0; value >>>= 7) {
      groups.unshift((value & 0x7f) | 0x80);
    }
    bytes.push(...groups);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** UTCTime through 2049, GeneralizedTime after, as RFC 5280 requires. */
function time(date: Date): Buffer {
  const iso = date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const year = date.getUTCFullYear();
  return year >= 1950 && year < 2050
    ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`, "ascii"))
    : tlv(0x18, Buffer.from(`${iso}Z`, "ascii"));
}

// --- X.509 -------------------------------------------------------------------

const ECDSA_WITH_SHA256 = sequence(oid("1.2.840.10045.4.3.2"));

const name = (commonName: string) =>
  sequence(set(sequence(oid("2.5.4.3"), utf8String(commonName))));

const extension = (id: string, critical: boolean, value: Buffer) =>
  sequence(oid(id), ...(critical ? [boolean(true)] : []), octetString(value));

type Subject = { dns?: string[]; ip?: string[] };

function subjectAltName({ dns = [], ip = [] }: Subject): Buffer {
  const names = [
    ...dns.map((host) => tlv(0x82, Buffer.from(host, "ascii"))),
    ...ip.map((address) => tlv(0x87, ipBytes(address))),
  ];
  return extension("2.5.29.17", false, sequence(...names));
}

function ipBytes(address: string): Buffer {
  if (isIPv4(address)) return Buffer.from(address.split(".").map(Number));
  throw new Error(`test certificates only encode IPv4, not ${address}`);
}

type Issue = {
  commonName: string;
  publicKey: KeyObject;
  issuer: { commonName: string; privateKey: KeyObject };
  notBefore: Date;
  notAfter: Date;
  authority: boolean;
  subject?: Subject;
};

function issue(spec: Issue): string {
  const extensions = spec.authority
    ? [
        extension("2.5.29.19", true, sequence(boolean(true))),
        // keyCertSign and cRLSign: bits 5 and 6, one unused bit.
        extension("2.5.29.15", true, bitString(Buffer.from([0x06]), 1)),
      ]
    : [
        extension("2.5.29.19", true, sequence()),
        // digitalSignature: bit 0, seven unused bits.
        extension("2.5.29.15", true, bitString(Buffer.from([0x80]), 7)),
        extension("2.5.29.37", false, sequence(oid("1.3.6.1.5.5.7.3.1"))),
        subjectAltName(spec.subject ?? {}),
      ];

  const serial = randomBytes(12);
  serial[0] = (serial[0] ?? 0) & 0x7f;

  const tbs = sequence(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial),
    ECDSA_WITH_SHA256,
    name(spec.issuer.commonName),
    sequence(time(spec.notBefore), time(spec.notAfter)),
    name(spec.commonName),
    spec.publicKey.export({ type: "spki", format: "der" }),
    explicit(3, sequence(...extensions)),
  );

  const signature = sign("sha256", tbs, spec.issuer.privateKey);
  return pem("CERTIFICATE", sequence(tbs, ECDSA_WITH_SHA256, bitString(signature)));
}

function pem(label: string, der: Buffer): string {
  const lines = der.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

const keyPair = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });

const privatePem = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "pem" }).toString();

export function createTestCertificates(now = new Date()): TestCertificates {
  const day = 24 * 60 * 60 * 1000;
  const from = new Date(now.getTime() - day);
  const until = new Date(now.getTime() + day);

  const authority = keyPair();
  const caName = "CycleFit test-only CA";
  const issuer = { commonName: caName, privateKey: authority.privateKey };

  const ca = issue({
    commonName: caName,
    publicKey: authority.publicKey,
    issuer,
    notBefore: from,
    notAfter: until,
    authority: true,
  });

  const server = (
    commonName: string,
    subject: Subject,
    window: { notBefore: Date; notAfter: Date } = { notBefore: from, notAfter: until },
    selfSigned = false,
  ): TestServerCertificate => {
    const pair = keyPair();
    const cert = issue({
      commonName,
      publicKey: pair.publicKey,
      issuer: selfSigned ? { commonName, privateKey: pair.privateKey } : issuer,
      authority: false,
      subject,
      ...window,
    });
    return { cert, key: privatePem(pair.privateKey) };
  };

  const media = { dns: ["media.example.com"] };

  return {
    ca,
    media: server("media.example.com", media),
    other: server("other.example.com", { dns: ["other.example.com"] }),
    ipOnly: server("127.0.0.1", { ip: ["127.0.0.1"] }),
    expired: server("media.example.com", media, {
      notBefore: new Date(now.getTime() - 2 * day),
      notAfter: from,
    }),
    notYetValid: server("media.example.com", media, {
      notBefore: until,
      notAfter: new Date(now.getTime() + 2 * day),
    }),
    selfSigned: server("media.example.com", media, undefined, true),
  };
}
