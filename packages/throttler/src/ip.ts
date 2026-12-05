import type { RequestContext } from '@bunavel/http';

/**
 * Which proxies to believe about the client's address:
 * - `false` (default): the socket's peer address, from `server.requestIP()`. Headers are
 *   ignored, since any client can send them.
 * - a number `n` (or `true` for 1): you run `n` proxies that each append to
 *   X-Forwarded-For; the client is the entry the outermost one added (`n`-th from the right).
 *   Anything further left was written by the client and is ignored.
 * - `{ header }`: a single-value header your CDN sets and strips from client requests,
 *   such as `cf-connecting-ip` (Cloudflare), `fly-client-ip` or nginx's `x-real-ip`.
 */
export type TrustProxy = boolean | number | { header: string };

export interface ClientIpOptions {
  trustProxy?: TrustProxy;
  /**
   * Group IPv6 clients by this prefix length. Default 64: one host usually holds a whole
   * /64, so per-address limits would be trivial to dodge. `false` keys by full address.
   */
  ipv6Subnet?: number | false;
}

/**
 * The client's IP address for rate limiting, normalized: IPv4-mapped IPv6 (`::ffff:1.2.3.4`,
 * which Bun reports for IPv4 clients on a dual-stack socket) becomes plain IPv4, and IPv6
 * is cut to its subnet (`2001:db8:1:2::/64`). A forwarded value that isn't an IP address
 * falls back to the socket address. Undefined when there is no socket address (a Unix
 * socket, or `app.handle()` in tests).
 */
export function clientIp(ctx: RequestContext, options: ClientIpOptions = {}): string | undefined {
  const { trustProxy = false, ipv6Subnet = 64 } = options;
  let ip: string | undefined;
  if (typeof trustProxy === 'object') {
    const value = ctx.req.headers.get(trustProxy.header);
    if (value !== null) ip = forwardedIp(value);
  } else if (trustProxy !== false) {
    const hops = trustProxy === true ? 1 : trustProxy;
    const xff = ctx.req.headers.get('x-forwarded-for');
    if (xff !== null && hops >= 1) {
      const parts = xff.split(',');
      // Fewer entries than proxies: the request skipped a proxy, so no entry is trustworthy.
      if (parts.length >= hops) ip = forwardedIp(parts[parts.length - hops]!);
    }
  }
  ip ??= ctx.server.requestIP(ctx.req)?.address;
  return ip === undefined ? undefined : normalizeIp(ip, ipv6Subnet);
}

/**
 * A forwarded address, or undefined unless it parses as IPv4 or IPv6. A port, which some
 * proxies append (`1.2.3.4:80`, `[2001:db8::1]:443`), is removed.
 */
function forwardedIp(raw: string): string | undefined {
  let value = raw.trim();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end === -1 || !/^(?::\d{1,5})?$/.test(value.slice(end + 1))) return undefined;
    value = value.slice(1, end);
  } else if (/^[\d.]+:\d{1,5}$/.test(value)) {
    value = value.slice(0, value.indexOf(':'));
  }
  if (value.includes(':')) {
    const zone = value.indexOf('%');
    return expandIpv6((zone === -1 ? value : value.slice(0, zone)).toLowerCase())
      ? value
      : undefined;
  }
  return parseIpv4(value) ? value : undefined;
}

/**
 * `::ffff:1.2.3.4` → `1.2.3.4`; IPv6 → its `/subnet` prefix (`2001:db8:1:2::/64`), or its
 * canonical form (RFC 5952: lowercase, shortest) when `subnet` is false or 128. Input that
 * isn't an IP address comes back trimmed and lowercased.
 */
export function normalizeIp(ip: string, subnet: number | false = 64): string {
  const zone = ip.indexOf('%');
  const addr = (zone === -1 ? ip : ip.slice(0, zone)).trim().toLowerCase();
  if (!addr.includes(':')) {
    const octets = parseIpv4(addr);
    return octets ? octets.join('.') : addr;
  }
  const groups = expandIpv6(addr);
  if (!groups) return addr;
  if (groups[5] === 0xffff && groups.slice(0, 5).every((g) => g === 0)) {
    const [hi, lo] = [groups[6]!, groups[7]!];
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  if (subnet === false || subnet >= 128) return formatIpv6(groups);
  const masked = groups.map((g, i) => {
    const bits = Math.min(16, Math.max(0, subnet - i * 16));
    return bits === 0 ? 0 : g & (0xffff << (16 - bits)) & 0xffff;
  });
  return `${formatIpv6(masked)}/${subnet}`;
}

function parseIpv4(addr: string): number[] | undefined {
  const parts = addr.split('.');
  if (parts.length !== 4) return undefined;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return undefined;
    const n = Number(p);
    if (n > 255) return undefined;
    out.push(n);
  }
  return out;
}

/** RFC 5952: hex without leading zeros, the longest run (2+) of zero groups as '::'. */
function formatIpv6(groups: number[]): string {
  let best = -1;
  let bestLen = 1;
  for (let i = 0; i < 8;) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen) {
      best = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (best === -1) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

/** Eight 16-bit groups, or undefined if `addr` isn't valid IPv6. */
function expandIpv6(addr: string): number[] | undefined {
  const halves = addr.split('::');
  if (halves.length > 2) return undefined;
  const parse = (s: string) => (s === '' ? [] : s.split(':'));
  const head = parse(halves[0]!);
  const tail = halves.length === 2 ? parse(halves[1]!) : [];
  // A trailing dotted IPv4 ('64:ff9b::1.2.3.4') fills the last two groups.
  const last = (tail.length ? tail : head).at(-1);
  if (last?.includes('.')) {
    const octets = parseIpv4(last);
    if (!octets) return undefined;
    const pair = [
      ((octets[0]! << 8) | octets[1]!).toString(16),
      ((octets[2]! << 8) | octets[3]!).toString(16),
    ];
    (tail.length ? tail : head).splice(-1, 1, ...pair);
  }
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return undefined;
    out.push(parseInt(g, 16));
  }
  return out;
}
