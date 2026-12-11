import { expandIpv6 } from './expand-ipv6.util';
import { formatIpv6 } from './format-ipv6.util';
import { parseIpv4 } from './parse-ipv4.util';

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
