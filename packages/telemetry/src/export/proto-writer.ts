const encoder = new TextEncoder();

/**
 * A minimal protobuf writer, enough for OTLP: varints, fixed64/fixed32, doubles, strings,
 * bytes and nested messages (written to their own writer, then length-prefixed).
 */
export class ProtoWriter {
  private buf = new Uint8Array(256);
  private view = new DataView(this.buf.buffer);
  private pos = 0;

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;

    let size = this.buf.length * 2;

    while (size < this.pos + n) size *= 2;

    const next = new Uint8Array(size);

    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  private tag(field: number, wire: number): void {
    this.varint((field << 3) | wire);
  }

  varint(value: number): void {
    this.ensure(10);
    // Non-negative values below 2^53 (counts, enums, lengths).
    let v = value;

    while (v > 0x7f) {
      this.buf[this.pos++] = (v & 0x7f) | 0x80;
      v = Math.floor(v / 128);
    }

    this.buf[this.pos++] = v;
  }

  /** int64 as a varint: negatives take ten bytes (two's complement). */
  int64(field: number, value: number | bigint): void {
    this.tag(field, 0);
    let v = BigInt.asUintN(64, BigInt(value));

    this.ensure(10);

    while (v > 0x7fn) {
      this.buf[this.pos++] = Number(v & 0x7fn) | 0x80;
      v >>= 7n;
    }

    this.buf[this.pos++] = Number(v);
  }

  uint(field: number, value: number): void {
    if (!value) return;

    this.tag(field, 0);
    this.varint(value);
  }

  bool(field: number, value: boolean): void {
    this.tag(field, 0);
    this.varint(value ? 1 : 0);
  }

  fixed64(field: number, value: bigint): void {
    this.tag(field, 1);
    this.ensure(8);
    this.view.setBigUint64(this.pos, value, true);
    this.pos += 8;
  }

  fixed32(field: number, value: number): void {
    this.tag(field, 5);
    this.ensure(4);
    this.view.setUint32(this.pos, value >>> 0, true);
    this.pos += 4;
  }

  double(field: number, value: number): void {
    this.tag(field, 1);
    this.ensure(8);
    this.view.setFloat64(this.pos, value, true);
    this.pos += 8;
  }

  bytes(field: number, value: Uint8Array): void {
    this.tag(field, 2);
    this.varint(value.length);
    this.ensure(value.length);
    this.buf.set(value, this.pos);
    this.pos += value.length;
  }

  string(field: number, value: string | undefined): void {
    if (value === undefined || value === '') return;

    this.bytes(field, encoder.encode(value));
  }

  /** A string, written even when empty (a oneof's value). */
  text(field: number, value: string): void {
    this.bytes(field, encoder.encode(value));
  }

  /** A hex id (trace or span id) as bytes. */
  hex(field: number, value: string | undefined): void {
    if (!value) return;

    this.bytes(field, Uint8Array.from(Buffer.from(value, 'hex')));
  }

  message(field: number, write: (w: ProtoWriter) => void): void {
    const inner = new ProtoWriter();

    write(inner);
    this.bytes(field, inner.finish());
  }

  finish(): Uint8Array<ArrayBuffer> {
    return this.buf.subarray(0, this.pos);
  }
}
