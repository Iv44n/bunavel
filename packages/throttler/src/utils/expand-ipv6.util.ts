import { parseIpv4 } from './parse-ipv4.util';

/** Eight 16-bit groups, or undefined if `addr` isn't valid IPv6. */
export function expandIpv6(addr: string): number[] | undefined {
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
