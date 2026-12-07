// Minimal WHATWG URL global declaration for host-free ES2022 environments
// without pulling in DOM or @types/node globals.
declare const URL: {
  new (input: string): {
    hostname: string;
    username: string;
    password: string;
    pathname: string;
    search: string;
    hash: string;
    port: string;
  };
};

import {
  ProfileSchema,
  type Profile,
  type ProfileInput,
} from "@surge-dashboard/contract";
import { SurgeError } from "./errors.js";

export type AddressClass = "loopback" | "private-lan" | "public";

export interface ValidatedProfile extends Profile {
  readonly canonicalHost: string;
  readonly hostKind: "ipv4" | "ipv6" | "hostname";
  readonly addressClass: AddressClass | "hostname";
  readonly origin: string;
}

const CONTROL_OR_WHITESPACE_RE = /[\u0000-\u0020\u007f]/;
const FORBIDDEN_HOST_CHARS_RE = /[@/\\?#%]/;
const RFC1123_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const CANONICAL_DECIMAL_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/;

function parseCanonicalIPv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!CANONICAL_DECIMAL_OCTET_RE.test(part)) {
      return null;
    }
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function looksLikeNonCanonicalIPv4(rawHost: string): boolean {
  if (/^\d+$/.test(rawHost)) {
    return true;
  }
  if (/^0x[0-9a-f]+$/i.test(rawHost)) {
    return true;
  }
  const parts = rawHost.split(".");
  if (parts.length >= 1 && parts.length <= 4) {
    const allNumericLike = parts.every(
      (p) =>
        p.length > 0 &&
        (/^\d+$/.test(p) || /^0x[0-9a-f]+$/i.test(p)),
    );
    if (allNumericLike) {
      return parseCanonicalIPv4Octets(rawHost) === null;
    }
  }
  return false;
}

function parseIPv6Hextets(raw: string): number[] | null {
  if (!raw.includes(":")) {
    return null;
  }
  if (raw.includes("%")) {
    return null;
  }

  let input = raw.toLowerCase();
  const lastColon = input.lastIndexOf(":");
  const lastPart = input.slice(lastColon + 1);

  let ipv4TailHextets: [number, number] | null = null;
  if (lastPart.includes(".")) {
    const octets = parseCanonicalIPv4Octets(lastPart);
    if (!octets) {
      return null;
    }
    ipv4TailHextets = [
      (octets[0] << 8) | octets[1],
      (octets[2] << 8) | octets[3],
    ];
    if (lastColon > 0 && input[lastColon - 1] === ":") {
      // `::` immediately precedes the IPv4 tail (e.g. "64:ff9b::127.0.0.1");
      // keep both colons of `::` intact.
      input = input.slice(0, lastColon + 1);
    } else {
      input = input.slice(0, lastColon);
    }
  }

  const doubleColonIndex = input.indexOf("::");
  if (doubleColonIndex !== -1 && input.indexOf("::", doubleColonIndex + 2) !== -1) {
    return null;
  }

  const targetHextets = ipv4TailHextets ? 6 : 8;
  let head: string[] = [];
  let tail: string[] = [];

  if (doubleColonIndex !== -1) {
    const left = input.slice(0, doubleColonIndex);
    const right = input.slice(doubleColonIndex + 2);
    head = left.length > 0 ? left.split(":") : [];
    tail = right.length > 0 ? right.split(":") : [];
    if (head.length + tail.length >= targetHextets) {
      return null;
    }
  } else {
    head = input.split(":");
    if (head.length !== targetHextets) {
      return null;
    }
  }

  const parseGroup = (g: string): number | null => {
    if (!/^[0-9a-f]{1,4}$/.test(g)) {
      return null;
    }
    return Number.parseInt(g, 16);
  };

  const hextets: number[] = [];
  for (const g of head) {
    const val = parseGroup(g);
    if (val === null) return null;
    hextets.push(val);
  }
  if (doubleColonIndex !== -1) {
    const zeros = targetHextets - head.length - tail.length;
    for (let i = 0; i < zeros; i++) {
      hextets.push(0);
    }
    for (const g of tail) {
      const val = parseGroup(g);
      if (val === null) return null;
      hextets.push(val);
    }
  }
  if (ipv4TailHextets) {
    hextets.push(ipv4TailHextets[0], ipv4TailHextets[1]);
  }
  return hextets.length === 8 ? hextets : null;
}

function formatCanonicalIPv6(hextets: readonly number[]): string {
  // Find longest run of zeros for :: compression (RFC 5952)
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (hextets[i] === 0) {
      if (curStart === -1) {
        curStart = i;
        curLen = 1;
      } else {
        curLen++;
      }
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    return hextets.map((h) => h.toString(16)).join(":");
  }
  const left = hextets
    .slice(0, bestStart)
    .map((h) => h.toString(16))
    .join(":");
  const right = hextets
    .slice(bestStart + bestLen)
    .map((h) => h.toString(16))
    .join(":");
  return `${left}::${right}`;
}

export function classifyIPv4(octets: readonly [number, number, number, number]): {
  blocked: boolean;
  reason?: string;
  addressClass?: AddressClass;
} {
  const [a, b] = octets;

  // 0.0.0.0/8 (unspecified / "this" network)
  if (a === 0) {
    return { blocked: true, reason: "Unspecified IPv4 address range (0.0.0.0/8) is blocked" };
  }
  // 169.254.0.0/16 (cloud metadata & IPv4 link-local)
  if (a === 169 && b === 254) {
    return { blocked: true, reason: "Cloud metadata / link-local IPv4 range (169.254.0.0/16) is blocked" };
  }
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) {
    return { blocked: true, reason: "Multicast / reserved IPv4 range (224.0.0.0/3) is blocked" };
  }
  // 127.0.0.0/8 (loopback)
  if (a === 127) {
    return { blocked: false, addressClass: "loopback" };
  }
  // 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 (RFC1918 + CGNAT/Tailscale)
  if (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    return { blocked: false, addressClass: "private-lan" };
  }
  return { blocked: false, addressClass: "public" };
}

export function classifyIPv6(hextets: readonly number[]): {
  blocked: boolean;
  reason?: string;
  addressClass?: AddressClass;
} {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  const isAllZeroPrefix96 =
    h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0;

  // ::/128 (unspecified)
  if (isAllZeroPrefix96 && h6 === 0 && h7 === 0) {
    return { blocked: true, reason: "Unspecified IPv6 address (::) is blocked" };
  }
  // ::1/128 (loopback)
  if (isAllZeroPrefix96 && h6 === 0 && h7 === 1) {
    return { blocked: false, addressClass: "loopback" };
  }
  // ::/96 (deprecated IPv4-compatible IPv6)
  if (isAllZeroPrefix96) {
    return { blocked: true, reason: "IPv4-compatible IPv6 range (::/96) is blocked" };
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return { blocked: true, reason: "IPv4-mapped IPv6 range (::ffff:0:0/96) is blocked" };
  }
  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (h0 === 0x0064 && h1 === 0xff9b && ((h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) || h2 === 1)) {
    return { blocked: true, reason: "NAT64 IPv6 range (64:ff9b::/96) is blocked" };
  }
  // fe80::/10 (IPv6 link-local)
  if ((h0 & 0xffc0) === 0xfe80) {
    return { blocked: true, reason: "IPv6 link-local range (fe80::/10) is blocked" };
  }
  // ff00::/8 (multicast)
  if ((h0 & 0xff00) === 0xff00) {
    return { blocked: true, reason: "IPv6 multicast range (ff00::/8) is blocked" };
  }
  // fd00:ec2::254 (AWS EC2 IPv6 metadata endpoint)
  if (
    h0 === 0xfd00 &&
    h1 === 0x0ec2 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0 &&
    h6 === 0 &&
    h7 === 0x0254
  ) {
    return { blocked: true, reason: "Cloud metadata IPv6 address (fd00:ec2::254) is blocked" };
  }
  // fc00::/7 (Unique Local Addresses)
  if ((h0 & 0xfe00) === 0xfc00) {
    return { blocked: false, addressClass: "private-lan" };
  }
  return { blocked: false, addressClass: "public" };
}

export function classifyIpAddress(ip: string): {
  kind: "ipv4" | "ipv6";
  canonical: string;
  addressClass: AddressClass;
} {
  const trimmed = ip.trim();
  if (CONTROL_OR_WHITESPACE_RE.test(trimmed) || FORBIDDEN_HOST_CHARS_RE.test(trimmed)) {
    throw new SurgeError("INVALID_PROFILE", `Invalid IP address "${ip}"`);
  }

  const ipv4 = parseCanonicalIPv4Octets(trimmed);
  if (ipv4) {
    const result = classifyIPv4(ipv4);
    if (result.blocked || !result.addressClass) {
      throw new SurgeError("INVALID_PROFILE", result.reason ?? `Blocked IPv4 address "${ip}"`);
    }
    return { kind: "ipv4", canonical: ipv4.join("."), addressClass: result.addressClass };
  }

  const bare = trimmed.startsWith("[") && trimmed.endsWith("]")
    ? trimmed.slice(1, -1)
    : trimmed;
  const ipv6 = parseIPv6Hextets(bare);
  if (ipv6) {
    const result = classifyIPv6(ipv6);
    if (result.blocked || !result.addressClass) {
      throw new SurgeError("INVALID_PROFILE", result.reason ?? `Blocked IPv6 address "${ip}"`);
    }
    return {
      kind: "ipv6",
      canonical: formatCanonicalIPv6(ipv6),
      addressClass: result.addressClass,
    };
  }

  throw new SurgeError("INVALID_PROFILE", `Non-canonical or invalid IP literal "${ip}"`);
}

export function canonicalizeHost(rawHost: string): {
  canonicalHost: string;
  hostKind: "ipv4" | "ipv6" | "hostname";
  addressClass: AddressClass | "hostname";
} {
  if (rawHost.length === 0) {
    throw new SurgeError("INVALID_PROFILE", "Host must not be empty");
  }
  if (CONTROL_OR_WHITESPACE_RE.test(rawHost)) {
    throw new SurgeError("INVALID_PROFILE", "Host contains whitespace or control characters");
  }
  if (FORBIDDEN_HOST_CHARS_RE.test(rawHost)) {
    throw new SurgeError("INVALID_PROFILE", "Host contains forbidden characters (@, /, \\, ?, #, %)");
  }

  // Handle bracketed IPv6 literal
  if (rawHost.startsWith("[") || rawHost.endsWith("]")) {
    if (!(rawHost.startsWith("[") && rawHost.endsWith("]"))) {
      throw new SurgeError("INVALID_PROFILE", "Malformed bracketed IPv6 host");
    }
    const bare = rawHost.slice(1, -1);
    const classified = classifyIpAddress(bare);
    if (classified.kind !== "ipv6") {
      throw new SurgeError("INVALID_PROFILE", "Bracketed host must be a valid IPv6 literal");
    }
    return {
      canonicalHost: classified.canonical,
      hostKind: "ipv6",
      addressClass: classified.addressClass,
    };
  }

  // Unbracketed IPv6 literal
  if (rawHost.includes(":")) {
    const classified = classifyIpAddress(rawHost);
    return {
      canonicalHost: classified.canonical,
      hostKind: "ipv6",
      addressClass: classified.addressClass,
    };
  }

  // Strip trailing dots for hostname/IPv4 normalization (e.g. "localhost." -> "localhost")
  const withoutTrailingDots = rawHost.replace(/\.+$/, "");
  if (withoutTrailingDots.length === 0) {
    throw new SurgeError("INVALID_PROFILE", "Host must not be empty");
  }

  // Reject non-canonical IPv4 literals (octal, hex, integer, shorthand) BEFORE URL parsing
  if (looksLikeNonCanonicalIPv4(withoutTrailingDots)) {
    throw new SurgeError(
      "INVALID_PROFILE",
      `Non-canonical IPv4 literal "${rawHost}" is not permitted`,
    );
  }

  // Canonical IPv4 check
  const ipv4 = parseCanonicalIPv4Octets(withoutTrailingDots);
  if (ipv4) {
    const classified = classifyIpAddress(withoutTrailingDots);
    return {
      canonicalHost: classified.canonical,
      hostKind: "ipv4",
      addressClass: classified.addressClass,
    };
  }

  // IDNA / Punycode normalization via WHATWG URL
  let parsedHostname: string;
  try {
    const url = new URL(`http://${withoutTrailingDots}`);
    if (url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) {
      throw new SurgeError("INVALID_PROFILE", `Invalid hostname "${rawHost}"`);
    }
    parsedHostname = url.hostname.replace(/\.+$/, "").toLowerCase();
  } catch (err) {
    if (err instanceof SurgeError) throw err;
    throw new SurgeError("INVALID_PROFILE", `Invalid hostname "${rawHost}"`, { cause: err });
  }

  if (parsedHostname.length === 0 || parsedHostname.length > 253) {
    throw new SurgeError("INVALID_PROFILE", "Hostname length out of bounds");
  }

  // Ensure URL parser didn't convert an edge-case hostname into an IPv4 literal
  if (parseCanonicalIPv4Octets(parsedHostname) !== null) {
    throw new SurgeError("INVALID_PROFILE", `Non-canonical IPv4 literal "${rawHost}" is not permitted`);
  }

  const labels = parsedHostname.split(".");
  for (const label of labels) {
    if (!RFC1123_LABEL_RE.test(label)) {
      throw new SurgeError("INVALID_PROFILE", `Invalid hostname label "${label}"`);
    }
  }

  const isLocalhost =
    parsedHostname === "localhost" || parsedHostname.endsWith(".localhost");

  return {
    canonicalHost: parsedHostname,
    hostKind: "hostname",
    addressClass: isLocalhost ? "loopback" : "hostname",
  };
}

export function formatOrigin(
  scheme: "http" | "https",
  canonicalHost: string,
  hostKind: "ipv4" | "ipv6" | "hostname",
  port: number,
): string {
  const formattedHost = hostKind === "ipv6" ? `[${canonicalHost}]` : canonicalHost;
  return `${scheme}://${formattedHost}:${port}`;
}

export function validateProfile(input: ProfileInput): ValidatedProfile {
  const parsed = ProfileSchema.safeParse(input);
  if (!parsed.success) {
    throw new SurgeError(
      "INVALID_PROFILE",
      `Invalid profile: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }

  const profile = parsed.data;
  const { canonicalHost, hostKind, addressClass } = canonicalizeHost(profile.host);

  const isLoopback = addressClass === "loopback";
  if (profile.scheme === "http" && !isLoopback && !profile.allowInsecureRemoteHttp) {
    throw new SurgeError(
      "INVALID_PROFILE",
      "Plaintext http:// is only allowed for loopback hosts unless allowInsecureRemoteHttp is explicitly enabled",
    );
  }

  return {
    ...profile,
    host: canonicalHost,
    canonicalHost,
    hostKind,
    addressClass,
    origin: formatOrigin(profile.scheme, canonicalHost, hostKind, profile.port),
  };
}

export interface DnsValidationResult {
  readonly pinnedClass: AddressClass;
  readonly pinnedIps: readonly string[];
}

/**
 * Validates all resolved A/AAAA records for a hostname and enforces
 * cross-class DNS rebinding protection.
 */
export function validateResolvedAddresses(
  ips: readonly string[],
  previousPinnedClass?: AddressClass,
): DnsValidationResult {
  if (ips.length === 0) {
    throw new SurgeError("FORBIDDEN_HOST", "DNS resolution returned no addresses");
  }

  const canonicalIps: string[] = [];
  let resolvedClass: AddressClass | null = null;

  for (const ip of ips) {
    let classified: ReturnType<typeof classifyIpAddress>;
    try {
      classified = classifyIpAddress(ip);
    } catch (err) {
      throw new SurgeError(
        "FORBIDDEN_HOST",
        `Resolved IP "${ip}" is blocked or invalid`,
        { cause: err },
      );
    }

    if (resolvedClass === null) {
      resolvedClass = classified.addressClass;
    } else if (resolvedClass !== classified.addressClass) {
      throw new SurgeError(
        "FORBIDDEN_HOST",
        `Mixed address classes in DNS response (${resolvedClass} and ${classified.addressClass}) are rejected`,
      );
    }
    canonicalIps.push(classified.canonical);
  }

  if (resolvedClass === null) {
    throw new SurgeError("FORBIDDEN_HOST", "DNS resolution returned no valid addresses");
  }

  if (previousPinnedClass !== undefined && resolvedClass !== previousPinnedClass) {
    throw new SurgeError(
      "FORBIDDEN_HOST",
      `DNS rebinding detected: address class changed from ${previousPinnedClass} to ${resolvedClass}`,
    );
  }

  return {
    pinnedClass: resolvedClass,
    pinnedIps: canonicalIps,
  };
}

export function createDnsRebindingValidator(initialPinnedClass?: AddressClass) {
  let pinnedClass: AddressClass | undefined = initialPinnedClass;

  return {
    get pinnedClass(): AddressClass | undefined {
      return pinnedClass;
    },
    validate(ips: readonly string[]): DnsValidationResult {
      const result = validateResolvedAddresses(ips, pinnedClass);
      pinnedClass = result.pinnedClass;
      return result;
    },
  };
}
