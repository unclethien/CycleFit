import type { LookupFn } from "./types.ts";

/**
 * What a URL has to be before this server will fetch it.
 *
 * The inbox takes a URL from the user and fetches it server-side, which is the
 * textbook shape of a server-side request forgery: on a home server the
 * interesting targets are the router, the NAS API and the container network,
 * all of which are one hostname away. So the rules are a whitelist and they run
 * in two places — lexically before anything is fetched, and again on the
 * resolved address of every hop, because a public name is free to point at
 * 192.168.1.1 and a redirect is free to point anywhere.
 *
 * Both functions return a reason instead of throwing: refusing a link is an
 * ordinary answer the screen shows a sentence for, not an exception.
 */

export type UrlCheck =
  { ok: true; url: URL } | { ok: false; reason: "not_http" | "private_host" };

export type AddressCheck =
  { ok: true } | { ok: false; reason: "private_host" | "unreachable" };

/** Hostnames that only ever mean "this machine" or "this network". */
const PRIVATE_SUFFIXES = [".local", ".internal", ".localdomain", ".home", ".lan"];

const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function parseIpv4(address: string): number[] | null {
  if (!IPV4_PATTERN.test(address)) return null;

  const octets = address.split(".").map((part) => Number.parseInt(part, 10));
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

/**
 * Loopback, the private ranges, link-local, carrier NAT and the unspecified
 * address. Anything in here is refused whether the user typed it or DNS
 * returned it.
 */
function isPrivateIpv4(address: string): boolean {
  const octets = parseIpv4(address);
  if (octets === null) return false;

  const [a = 0, b = 0] = octets;

  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;

  return false;
}

function isPrivateIpv6(address: string): boolean {
  const lower = address.toLowerCase().replace(/%.*$/, "");

  // `::ffff:192.168.0.1` and `::192.168.0.1` are the same targets wearing an
  // IPv6 hat, so they are judged as the IPv4 address they carry.
  const mapped = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (mapped?.[1] !== undefined) return isPrivateIpv4(mapped[1]);

  if (lower === "::" || lower === "::1") return true;
  if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(lower)) return true;
  if (/^ff[0-9a-f]{2}:/.test(lower)) return true;

  return false;
}

export function isPrivateAddress(address: string): boolean {
  return address.includes(":") ? isPrivateIpv6(address) : isPrivateIpv4(address);
}

/**
 * `text` → a URL this server is willing to consider.
 *
 * Literal addresses are refused outright rather than range-checked: a public
 * literal IP has no legitimate use here, and refusing the whole shape removes a
 * class of parsing tricks. Credentials in the URL are refused as a shape too —
 * they exist in link-fetching bugs to smuggle a host past a naive parser.
 */
export function parsePublicHttpUrl(text: string): UrlCheck {
  let url: URL;

  try {
    url = new URL(text.trim());
  } catch {
    return { ok: false, reason: "not_http" };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "not_http" };
  }

  if (url.username !== "" || url.password !== "")
    return { ok: false, reason: "not_http" };

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname === "") return { ok: false, reason: "not_http" };

  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    return { ok: false, reason: "private_host" };
  }

  if (PRIVATE_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return { ok: false, reason: "private_host" };
  }

  // A single-label host has no public DNS meaning; on a home network it is a
  // container name or a router alias.
  if (!hostname.includes(".")) return { ok: false, reason: "private_host" };

  if (IPV4_PATTERN.test(hostname) || hostname.includes(":")) {
    return { ok: false, reason: "private_host" };
  }

  return { ok: true, url };
}

/**
 * The second half: every address the hostname resolves to has to be public.
 *
 * Every address, not the first one — a name that returns one public and one
 * private address is exactly how this check gets bypassed. A lookup that fails
 * is `unreachable`, which is a different sentence on screen from a refusal.
 */
export async function assertPublicAddress(
  hostname: string,
  lookup: LookupFn,
): Promise<AddressCheck> {
  let addresses: readonly { address: string; family: number }[];

  try {
    addresses = await lookup(hostname);
  } catch {
    return { ok: false, reason: "unreachable" };
  }

  if (addresses.length === 0) return { ok: false, reason: "unreachable" };
  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    return { ok: false, reason: "private_host" };
  }

  return { ok: true };
}
