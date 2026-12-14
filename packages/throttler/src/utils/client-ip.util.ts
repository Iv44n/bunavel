import type { RequestContext } from '@bunavel/http';
import type { ClientIpOptions } from '../interfaces/client-ip-options.interface';
import { forwardedIp } from './forwarded-ip.util';
import { normalizeIp } from './normalize-ip.util';

/**
 * The client's IP address for rate limiting, normalized: IPv4-mapped IPv6 (`::ffff:1.2.3.4`,
 * which Bun reports for IPv4 clients on a dual-stack socket) becomes plain IPv4, and IPv6
 * is cut to its subnet (`2001:db8:1:2::/64`). A forwarded value that isn't an IP address
 * falls back to the socket address. Undefined when there is no socket address (a Unix
 * socket, `app.handle()` in tests, a microservice message).
 *
 * Takes any context with `ip()`: an HTTP Context, a resolver's GqlExecutionContext (its HTTP
 * request's address; over graphql-ws, the upgrade request's) or a gateway message's WsContext
 * (the connection's). Forwarded headers are read from the context's `req`, when it has one.
 */
export function clientIp(ctx: RequestContext, options: ClientIpOptions = {}): string | undefined {
  const { trustProxy = false, ipv6Subnet = 64 } = options;
  let ip: string | undefined;

  if (typeof trustProxy === 'object') {
    const value = headersOf(ctx)?.get(trustProxy.header) ?? null;

    if (value !== null) ip = forwardedIp(value);
  } else if (trustProxy !== false) {
    const hops = trustProxy === true ? 1 : trustProxy;
    const xff = headersOf(ctx)?.get('x-forwarded-for') ?? null;

    if (xff !== null && hops >= 1) {
      const parts = xff.split(',');

      // Fewer entries than proxies: the request skipped a proxy, so no entry is trustworthy.
      if (parts.length >= hops) ip = forwardedIp(parts[parts.length - hops]!);
    }
  }

  ip ??= socketIp(ctx);

  return ip === undefined ? undefined : normalizedOnce(ip, ipv6Subnet);
}

/** The request's headers; a microservice message has no request. */
function headersOf(ctx: RequestContext): Headers | undefined {
  return (ctx as { req?: Request }).req?.headers;
}

/**
 * The socket's address, from the context's `ip()`: Bun's `requestIP()` on an HTTP request
 * (and under a resolver; over graphql-ws, the address the socket was opened from), the
 * connection's on a gateway message. A stand-in without `ip()` is asked through its
 * `server.requestIP()`. A microservice message (an RpcContext) has no address.
 */
function socketIp(ctx: RequestContext): string | undefined {
  const c = ctx as Partial<RequestContext>;

  if (typeof c.ip === 'function') return c.ip();

  return typeof c.server?.requestIP === 'function'
    ? c.server.requestIP(ctx.req)?.address
    : undefined;
}

/** normalizeIp() results per subnet setting: clients repeat, and parsing IPv6 isn't free. */
const normalized = new Map<number | false, Map<string, string>>();
/** Entries per subnet setting; forwarded values are client-chosen, so the cache is bounded. */
const MAX_CACHED = 10_000;

function normalizedOnce(ip: string, subnet: number | false): string {
  // Longer than any IPv6 text form (45 characters): not an address worth remembering.
  if (ip.length > 45) return normalizeIp(ip, subnet);

  let cache = normalized.get(subnet);

  if (cache === undefined) normalized.set(subnet, (cache = new Map()));

  let out = cache.get(ip);

  if (out === undefined) {
    if (cache.size >= MAX_CACHED) cache.clear();

    cache.set(ip, (out = normalizeIp(ip, subnet)));
  }

  return out;
}
