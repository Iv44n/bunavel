// Random ids sliced from a pool of hex text refilled 16 KiB of randomness at a time: one
// crypto.getRandomValues() call and one hex conversion serve about 680 spans.
const BYTES = 16 * 1024;
let pool = '';
let offset = 0;

function hex(chars: number): string {
  if (offset + chars > pool.length) {
    pool = Buffer.from(crypto.getRandomValues(new Uint8Array(BYTES))).toString('hex');
    offset = 0;
  }

  const out = pool.slice(offset, offset + chars);

  offset += chars;

  // All-zero ids are invalid (W3C): vanishingly rare, but never sent.
  return /[^0]/.test(out) ? out : hex(chars);
}

export const newTraceId = (): string => hex(32);
export const newSpanId = (): string => hex(16);
