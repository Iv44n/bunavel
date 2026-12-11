import { MqttProtocolError } from './mqtt-constants';

/** Bytes a variable byte integer takes. */
export const varintSize = (n: number): number =>
  n < 128 ? 1 : n < 16_384 ? 2 : n < 2_097_152 ? 3 : 4;

/** Bytes a string takes on the wire: its UTF-8 length, plus its 2-byte length. */
export const stringSize = (s: string): number => 2 + Buffer.byteLength(s);

/**
 * A growable output buffer the packets of a tick are encoded into, then written to the
 * socket at once. Its memory is reused once the socket took everything.
 */
export class OutBuffer {
  buf: Buffer;
  pos = 0;

  constructor(size = 16 * 1024) {
    this.buf = Buffer.allocUnsafe(size);
  }

  /** Room for `n` more bytes. */
  ensure(n: number): void {
    const need = this.pos + n;

    if (need <= this.buf.length) return;

    let size = this.buf.length * 2;

    while (size < need) size *= 2;

    const next = Buffer.allocUnsafe(size);

    this.buf.copy(next, 0, 0, this.pos);
    this.buf = next;
  }

  u8(n: number): void {
    this.buf[this.pos++] = n;
  }

  u16(n: number): void {
    this.buf[this.pos++] = n >>> 8;
    this.buf[this.pos++] = n & 0xff;
  }

  u32(n: number): void {
    this.buf.writeUInt32BE(n >>> 0, this.pos);
    this.pos += 4;
  }

  varint(n: number): void {
    do {
      let byte = n % 128;

      n = Math.floor(n / 128);

      if (n > 0) byte |= 0x80;

      this.buf[this.pos++] = byte;
    } while (n > 0);
  }

  /** A string with its 2-byte length; `bytes` is its UTF-8 length, known already. */
  str(s: string, bytes: number): void {
    if (bytes > 65_535)
      throw new Error(`MQTT: a string of ${bytes} bytes, over the 65535 MQTT allows`);

    this.u16(bytes);

    if (bytes > 0) this.pos += this.buf.write(s, this.pos, bytes, 'utf8');
  }

  /** Binary data with its 2-byte length. */
  bin(b: Uint8Array): void {
    if (b.length > 65_535)
      throw new Error(`MQTT: binary data of ${b.length} bytes, over the 65535 MQTT allows`);

    this.u16(b.length);
    this.raw(b);
  }

  raw(b: Uint8Array): void {
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }

  /** The payload as it goes: a string as UTF-8 (its length known), bytes as they are. */
  payload(p: string | Uint8Array, bytes: number): void {
    if (typeof p === 'string') this.pos += this.buf.write(p, this.pos, bytes, 'utf8');
    else this.raw(p);
  }

  /** Drop the first `n` bytes (written to the socket), keeping the rest. */
  consume(n: number): void {
    if (n >= this.pos) {
      this.pos = 0;

      return;
    }

    this.buf.copy(this.buf, 0, n, this.pos);
    this.pos -= n;
  }
}

/** Bounds-checked reads over one packet's bytes: past its end is a malformed packet. */
export class InCursor {
  constructor(
    readonly buf: Buffer,
    public at: number,
    readonly end: number,
  ) {}

  private need(n: number): void {
    if (this.at + n > this.end) throw new MqttProtocolError('a malformed packet (truncated)');
  }

  get left(): number {
    return this.end - this.at;
  }

  u8(): number {
    this.need(1);

    return this.buf[this.at++]!;
  }

  u16(): number {
    this.need(2);
    const n = (this.buf[this.at]! << 8) | this.buf[this.at + 1]!;

    this.at += 2;

    return n;
  }

  u32(): number {
    this.need(4);
    const n = this.buf.readUInt32BE(this.at);

    this.at += 4;

    return n;
  }

  varint(): number {
    let n = 0;
    let mul = 1;

    for (let i = 0; i < 4; i++) {
      const byte = this.u8();

      n += (byte & 0x7f) * mul;

      if ((byte & 0x80) === 0) return n;

      mul *= 128;
    }

    throw new MqttProtocolError('a malformed variable byte integer');
  }

  str(): string {
    const n = this.u16();

    this.need(n);
    const s = this.buf.toString('utf8', this.at, this.at + n);

    this.at += n;

    return s;
  }

  bin(): Buffer {
    const n = this.u16();

    this.need(n);
    const b = this.buf.subarray(this.at, this.at + n);

    this.at += n;

    return b;
  }
}
