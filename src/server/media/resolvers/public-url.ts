import { BlockList, isIP } from "node:net";

/**
 * What a URL has to be before this server will fetch it.
 *
 * The inbox takes a URL from the user and fetches it server-side, which is the
 * textbook shape of a server-side request forgery: on a home server the
 * interesting targets are the router, the NAS API and the container network,
 * all of which are one hostname away. So the rules are a whitelist and they run
 * in two places — lexically before anything is fetched, and again on the
 * resolved address of every hop, because a public name is free to point at
 * 192.168.1.1 and a redirect is free to point anywhere. The second place is the
 * pinned transport in `../public-http.ts`: it runs `checkAnswers` on every
 * request and connects only to the addresses that passed, so the answer
 * checked is the answer used.
 *
 * `parsePublicHttpUrl` and `checkAnswers` return a reason instead of throwing:
 * refusing a link is an ordinary answer the screen shows a sentence for, not
 * an exception.
 */

export type UrlCheck =
  { ok: true; url: URL } | { ok: false; reason: "not_http" | "private_host" };

/**
 * Hostnames that only ever mean "this machine" or "this network". `home.arpa`
 * is the special-use domain for home networks (RFC 8375).
 */
const PRIVATE_SUFFIXES = [
  ".local",
  ".internal",
  ".localdomain",
  ".home",
  ".lan",
  ".home.arpa",
];

/**
 * The address policy.
 *
 * Judged by Node's own parser (`net.isIP`) and CIDR matcher (`net.BlockList`)
 * rather than by patterns, so the check and the socket that later connects read
 * a string the same way — a checker and a connector that disagree about what
 * an address means is the classic way past a rule like this. `isIP` is strict:
 * `127.1`, `0x7f.1`, octal and integer spellings are not addresses to it, and
 * so they are refused rather than guessed at.
 *
 * IPv4 is a denylist of the special-use blocks. IPv6 is an allowlist: global
 * unicast `2000::/3` only, minus the special-use blocks inside it. Everything
 * outside it — loopback, unique-local, link-local, multicast, the NAT64
 * prefixes, the IPv4-compatible and IPv4-mapped forms, and space not yet
 * allocated — is refused without being unwrapped, including a mapped address
 * whose IPv4 half is public. A resolver has no reason to answer in that shape.
 *
 * One list per family, and each address is only checked against its own: a
 * BlockList matches IPv4 rules against IPv4-mapped IPv6 addresses, and an IPv6
 * rule covering `::ffff:0:0/96` would match every IPv4 address.
 */
function blockList(family: "ipv4" | "ipv6", subnets: readonly string[]): BlockList {
  const list = new BlockList();
  for (const subnet of subnets) {
    const [network = "", prefix = ""] = subnet.split("/");
    list.addSubnet(network, Number(prefix), family);
  }
  return list;
}

const IPV4_DENIED = blockList("ipv4", [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  // Also holds the limited broadcast address, 255.255.255.255.
  "240.0.0.0/4",
]);

const IPV6_GLOBAL_UNICAST = blockList("ipv6", ["2000::/3"]);

const IPV6_DENIED = blockList("ipv6", [
  // Teredo, benchmarking, ORCHID and the other IETF protocol assignments.
  "2001::/23",
  "2001:db8::/32",
  // 6to4, which carries an IPv4 address inside it.
  "2002::/16",
  "3fff::/20",
  "5f00::/16",
]);

/**
 * Whether this server may open a connection to `address`.
 *
 * `family` is the family the resolver claimed, when there is one; an answer
 * whose claim does not match its address is refused, not corrected. So is
 * anything with a zone (`%eth0`), which `isIP` accepts and BlockList ignores,
 * and anything `isIP` does not accept at all — an address this cannot classify
 * is never "public" by default.
 */
export function isPublicAddress(address: string, family?: number): boolean {
  if (address.includes("%")) return false;

  const parsed = isIP(address);
  if (parsed === 0) return false;
  if (family !== undefined && family !== parsed) return false;

  if (parsed === 4) return !IPV4_DENIED.check(address, "ipv4");

  return (
    IPV6_GLOBAL_UNICAST.check(address, "ipv6") && !IPV6_DENIED.check(address, "ipv6")
  );
}

export function isPrivateAddress(address: string): boolean {
  return !isPublicAddress(address);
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

  // Every trailing dot, so `localhost..` is judged as `localhost`.
  const hostname = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (hostname === "") return { ok: false, reason: "not_http" };

  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    return { ok: false, reason: "private_host" };
  }

  if (
    PRIVATE_SUFFIXES.some(
      (suffix) => hostname.endsWith(suffix) || hostname === suffix.slice(1),
    )
  ) {
    return { ok: false, reason: "private_host" };
  }

  // A single-label host has no public DNS meaning; on a home network it is a
  // container name or a router alias.
  if (!hostname.includes(".")) return { ok: false, reason: "private_host" };

  // The URL parser has already rewritten `0x7f.1` and `2130706433` to dotted
  // decimal, so one `isIP` covers every spelling of a literal.
  if (isIP(hostname) !== 0 || hostname.includes(":")) {
    return { ok: false, reason: "private_host" };
  }

  return { ok: true, url };
}

export type CheckedAnswers =
  | { ok: true; addresses: readonly { address: string; family: 4 | 6 }[] }
  | { ok: false; reason: "private_host" | "unreachable" };

/**
 * A resolver's answer, read once into plain values and judged by `policy`.
 *
 * Every address, not the first one — a name that returns one public and one
 * private address is exactly how this check gets bypassed. And each property
 * is read exactly once, from its own data descriptor: an injected resolver can
 * hand back a getter or a proxy that answers "public" to the check and
 * something else to whoever reads it next, so the value checked has to be the
 * value used, and an entry that is not plain data is not one this can
 * classify. Anything but a non-empty list is `unreachable`, the same as a
 * lookup that failed.
 */
export function checkAnswers(
  answers: unknown,
  policy: (address: string, family: number) => boolean = isPublicAddress,
): CheckedAnswers {
  if (!Array.isArray(answers)) return { ok: false, reason: "unreachable" };

  const addresses: { address: string; family: 4 | 6 }[] = [];

  try {
    for (const entry of answers as unknown[]) {
      if (typeof entry !== "object" || entry === null) {
        return { ok: false, reason: "private_host" };
      }

      const address = dataValue(entry, "address");
      const family = dataValue(entry, "family");
      if (typeof address !== "string" || typeof family !== "number") {
        return { ok: false, reason: "private_host" };
      }
      if (!policy(address, family)) return { ok: false, reason: "private_host" };

      addresses.push({ address, family: isIP(address) === 6 ? 6 : 4 });
    }
  } catch {
    // A getter or proxy trap that throws is an answer nobody can classify.
    return { ok: false, reason: "private_host" };
  }

  if (addresses.length === 0) return { ok: false, reason: "unreachable" };
  return { ok: true, addresses };
}

/** An own data property's value, read once; undefined for anything else. */
function dataValue(entry: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(entry, key);
  return descriptor !== undefined && "value" in descriptor
    ? (descriptor.value as unknown)
    : undefined;
}
