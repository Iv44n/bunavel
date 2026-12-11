/** An address as bytes: 4 for IPv4, 16 for IPv6. */
export type IpBytes = Uint8Array;

/** Strict dotted-quad IPv4 (four decimal parts, 0-255, no leading zeros). */
export function parseIPv4(text: string): IpBytes | undefined {
  const parts = text.split('.');

  if (parts.length !== 4) return undefined;

  const out = new Uint8Array(4);

  for (let i = 0; i < 4; i++) {
    const p = parts[i]!;

    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return undefined;

    const n = Number(p);

    if (n > 255) return undefined;

    out[i] = n;
  }

  return out;
}

/** IPv6, with `::` compression and an optional trailing dotted IPv4. Zone ids are refused. */
export function parseIPv6(text: string): IpBytes | undefined {
  let s = text;

  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);

  if (s.includes('%') || !/^[0-9a-fA-F:.]+$/.test(s)) return undefined;

  const halves = s.split('::');

  if (halves.length > 2) return undefined;

  const groups = (part: string): number[] | undefined => {
    if (part === '') return [];

    const out: number[] = [];
    const items = part.split(':');

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;

      if (i === items.length - 1 && item.includes('.')) {
        const v4 = parseIPv4(item);

        if (!v4) return undefined;

        out.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(item)) return undefined;

        out.push(Number.parseInt(item, 16));
      }
    }

    return out;
  };

  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];

  if (!head || !tail) return undefined;

  const missing = 8 - head.length - tail.length;

  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;

  const all = [
    ...head,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => 0),
    ...tail,
  ];
  const out = new Uint8Array(16);

  all.forEach((g, i) => {
    out[i * 2] = g >> 8;
    out[i * 2 + 1] = g & 0xff;
  });

  return out;
}

export function parseIp(text: string): IpBytes | undefined {
  return parseIPv4(text) ?? parseIPv6(text);
}

export function formatIp(bytes: IpBytes): string {
  if (bytes.length === 4) return bytes.join('.');

  const groups: string[] = [];

  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i]! << 8) | bytes[i + 1]!).toString(16));

  return groups.join(':');
}

/** A CIDR block, parsed once. */
export interface Cidr {
  bytes: IpBytes;
  prefix: number;
}

export function parseCidr(text: string): Cidr | undefined {
  const [addr, len] = text.trim().split('/');
  const bytes = parseIp(addr ?? '');

  if (!bytes) return undefined;

  const max = bytes.length * 8;
  const prefix = len === undefined ? max : /^\d{1,3}$/.test(len) ? Number(len) : Number.NaN;

  if (!(prefix >= 0 && prefix <= max)) return undefined;

  return { bytes, prefix };
}

export function inCidr(ip: IpBytes, cidr: Cidr): boolean {
  if (ip.length !== cidr.bytes.length) return false;

  let bits = cidr.prefix;

  for (let i = 0; bits > 0; i++, bits -= 8) {
    const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;

    if ((ip[i]! & mask) !== (cidr.bytes[i]! & mask)) return false;
  }

  return true;
}

export const cidrs = (list: readonly string[]): Cidr[] =>
  list.map((c) => {
    const parsed = parseCidr(c);

    if (!parsed) throw new TypeError(`not a CIDR: ${c}`);

    return parsed;
  });
