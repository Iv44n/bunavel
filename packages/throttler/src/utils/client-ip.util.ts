import type { RequestContext } from '@bunavel/http';
import type { ClientIpOptions } from '../interfaces/client-ip-options.interface';
import { forwardedIp } from './forwarded-ip.util';
import { normalizeIp } from './normalize-ip.util';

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
