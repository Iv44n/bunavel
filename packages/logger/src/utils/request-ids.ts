const HEX: string[] = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
const random = new Uint8Array(8);

let lastMs = -1;
let prefix = '';
let tail = '';
let seq = 0;

/**
 * UUIDv7 request ids, time-ordered like `Bun.randomUUIDv7()` and several times cheaper per
 * request: the millisecond part and 62 random bits are made once per millisecond, and a
 * 12-bit sequence tells the ids of one millisecond apart (past 4096 the clock part moves on,
 * so ids stay unique and ordered).
 */
export function requestUuid(now = Date.now()): string {
  if (now > lastMs) {
    lastMs = now;
    seq = 0;
    refresh();
  } else if (++seq > 0xfff) {
    lastMs++;
    seq = 0;
    refresh();
  }

  return `${prefix}7${HEX[seq >> 8]![1]}${HEX[seq & 0xff]}-${tail}`;
}

function refresh(): void {
  const ms = lastMs.toString(16).padStart(12, '0');

  prefix = `${ms.slice(0, 8)}-${ms.slice(8, 12)}-`;
  crypto.getRandomValues(random);
  // Variant 10xx in the top bits.
  const v = HEX[(random[0]! & 0x3f) | 0x80]!;

  tail = `${v}${HEX[random[1]!]}-${HEX[random[2]!]}${HEX[random[3]!]}${HEX[random[4]!]}${HEX[random[5]!]}${HEX[random[6]!]}${HEX[random[7]!]}`;
}
