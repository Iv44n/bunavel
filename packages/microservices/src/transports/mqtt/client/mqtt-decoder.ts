import { MqttProtocolError } from './mqtt-constants';

/** One packet as framed: its first byte, and its body's bytes (`buf[start..end)`). */
export type OnFrame = (first: number, buf: Buffer, start: number, end: number) => void;

/** The fixed-header flags each type must carry (PUBLISH's are its own). */
const FLAGS: readonly number[] = [-1, 0, 0, -1, 0, 0, 2, 0, 2, 0, 2, 0, 0, 0, 0, 0];

/**
 * Cuts a byte stream into MQTT packets, as a state machine: a packet split across chunks
 * is resumed where it stopped, several packets in one chunk are all read, and a packet
 * that fits in its chunk is handed over in place, without a copy. Memory is bounded: a
 * packet over `maxPacketSize` is refused from its header, before its bytes arrive, and a
 * Remaining Length longer than 4 bytes is malformed. Errors are MqttProtocolError; after
 * one the reader must be dropped with its connection.
 */
export class PacketReader {
  /** Up to 4 bytes of a fixed header split across chunks. */
  private head: Buffer | undefined;
  /** A packet whose body is still arriving. */
  private body: Buffer | undefined;
  private bodyAt = 0;
  private first = 0;

  constructor(private readonly maxPacketSize: number) {}

  /** Bytes held for a packet not complete yet. */
  get buffered(): number {
    return (this.head?.length ?? 0) + (this.body ? this.bodyAt : 0);
  }

  push(input: Buffer, onFrame: OnFrame): void {
    let chunk = input;
    let i = 0;

    if (this.body) {
      i = this.fill(chunk, 0, onFrame);

      if (this.body) return;
    } else if (this.head) {
      chunk = Buffer.concat([this.head, chunk]);
      this.head = undefined;
    }

    const n = chunk.length;

    while (i < n) {
      const first = chunk[i]!;
      const type = first >> 4;

      if (type === 0) throw new MqttProtocolError('a malformed packet (reserved type 0)');

      const flags = FLAGS[type]!;

      if (flags >= 0 && (first & 0x0f) !== flags)
        throw new MqttProtocolError(`a malformed packet (type ${type}, flags ${first & 0x0f})`);

      if (type === 3 && (first & 0x06) === 0x06)
        throw new MqttProtocolError('a malformed packet (PUBLISH with QoS 3)');

      let length = 0;
      let mul = 1;
      let j = i + 1;

      for (let k = 0; ; k++) {
        if (k === 4) throw new MqttProtocolError('a malformed packet (Remaining Length)');

        if (j >= n) {
          // The header itself is split: kept until the next chunk.
          this.head = Buffer.from(chunk.subarray(i));

          return;
        }

        const byte = chunk[j++]!;

        length += (byte & 0x7f) * mul;

        if ((byte & 0x80) === 0) break;

        mul *= 128;
      }

      if (length + (j - i) > this.maxPacketSize)
        throw new MqttProtocolError(
          `a packet of ${length + (j - i)} bytes, over the maximum of ${this.maxPacketSize}`,
          0x95,
        );

      if (j + length <= n) {
        onFrame(first, chunk, j, j + length);
        i = j + length;
        continue;
      }

      this.first = first;
      this.body = Buffer.allocUnsafe(length);
      this.bodyAt = 0;
      this.fill(chunk, j, onFrame);

      return;
    }
  }

  /** Copies what `chunk` has of the packet being read; hands it over once complete. */
  private fill(chunk: Buffer, at: number, onFrame: OnFrame): number {
    const body = this.body!;
    const take = Math.min(body.length - this.bodyAt, chunk.length - at);

    chunk.copy(body, this.bodyAt, at, at + take);
    this.bodyAt += take;

    if (this.bodyAt === body.length) {
      this.body = undefined;
      onFrame(this.first, body, 0, body.length);
    }

    return at + take;
  }
}
