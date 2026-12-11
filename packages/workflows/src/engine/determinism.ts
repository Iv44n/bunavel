/**
 * @internal A small seeded PRNG (sfc32): `ctx.random()` and `ctx.uuid()` draw from one seeded
 * by the instance id, so a replay that makes the same calls in the same order gets the same
 * numbers.
 */
export class ReplayRandom {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: string) {
    const h = Bun.hash(seed);
    const hi = Number((typeof h === 'bigint' ? h : BigInt(h)) >> 32n) >>> 0;
    const lo = Number((typeof h === 'bigint' ? h : BigInt(h)) & 0xffffffffn) >>> 0;

    this.a = hi;
    this.b = lo;
    this.c = (hi ^ 0x9e3779b9) >>> 0;
    this.d = (lo ^ 0x85ebca6b) >>> 0;

    for (let i = 0; i < 12; i++) this.nextUint32();
  }

  nextUint32(): number {
    const t = (((this.a + this.b) >>> 0) + this.d) >>> 0;

    this.d = (this.d + 1) >>> 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) >>> 0;
    this.c = ((this.c << 21) | (this.c >>> 11)) >>> 0;
    this.c = (this.c + t) >>> 0;

    return t;
  }

  /** In [0, 1). */
  next(): number {
    return this.nextUint32() / 4_294_967_296;
  }

  /** A UUID in the v7 layout: `ms` as its timestamp, the rest from this source. */
  uuid(ms: number): string {
    const bytes = new Uint8Array(16);
    let t = Math.max(0, Math.floor(ms));

    for (let i = 5; i >= 0; i--) {
      bytes[i] = t % 256;
      t = Math.floor(t / 256);
    }

    for (let i = 6; i < 16; i += 4) {
      const r = this.nextUint32();

      bytes[i] = r & 0xff;
      bytes[i + 1] = (r >>> 8) & 0xff;

      if (i + 2 < 16) bytes[i + 2] = (r >>> 16) & 0xff;

      if (i + 3 < 16) bytes[i + 3] = (r >>> 24) & 0xff;
    }

    bytes[6] = (bytes[6]! & 0x0f) | 0x70;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Buffer.from(bytes).toString('hex');

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
}
