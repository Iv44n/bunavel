import { expandIpv6 } from './expand-ipv6.util';
import { parseIpv4 } from './parse-ipv4.util';

/**
 * A forwarded address, or undefined unless it parses as IPv4 or IPv6. A port, which some
 * proxies append (`1.2.3.4:80`, `[2001:db8::1]:443`), is removed.
 */
export function forwardedIp(raw: string): string | undefined {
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
