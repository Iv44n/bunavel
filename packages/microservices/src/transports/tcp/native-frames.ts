import { FrameError } from './frame-decoder';

/**
 * The native TCP framing. A connection opens with a preamble from each side, `\0BNV` and the
 * wire version, then a hello frame; after that, frames:
 *
 *   kind (one ASCII digit) | payload length in bytes (ASCII decimal) | `:` | payload
 *
 * Lengths count bytes, so frames are cut without decoding text, and a binary codec's payload
 * passes through untouched. The header is ASCII so a text payload's frame is a string the
 * socket encodes as it writes it (no copy of ours). The first byte, `\0`, can't start a frame
 * of the 'nest' wire (a decimal length), so a server tells the wires apart on it.
 */
export const PREAMBLE = Uint8Array.of(0x00, 0x42, 0x4e, 0x56, 0x01);
const MAGIC_LENGTH = 4;

/** The native wire version, the preamble's last byte. */
export const NATIVE_VERSION = 1;
/** Longest header: a kind digit, 10 length digits and the `:`. */
const MAX_HEADER = 12;
const COLON = 0x3a;
const ZERO = 0x30;
const MIN_BUFFER = 4096;

export const FrameKind = {
  HELLO: 0,
  REQUEST: 1,
  EVENT: 2,
  ITEM: 3,
  END: 4,
  ERROR: 5,
  CONTROL: 6,
} as const;
export type FrameKind = (typeof FrameKind)[keyof typeof FrameKind];

/** The kinds a server takes after the hello; a client takes the others. */
const SERVER_TAKES = new Set<number>([FrameKind.REQUEST, FrameKind.EVENT, FrameKind.CONTROL]);
const CLIENT_TAKES = new Set<number>([FrameKind.ITEM, FrameKind.END, FrameKind.ERROR]);

/** Whether `side` takes a frame of `kind` once the hello is done. */
export const takes = (side: 'server' | 'client', kind: number): boolean =>
  (side === 'server' ? SERVER_TAKES : CLIENT_TAKES).has(kind);

/** The kind of a packet a client sends: a request, an event, or a stream's control. */
export function clientKind(packet: { pattern?: unknown; id?: unknown }): FrameKind {
  if (packet.pattern === undefined) return FrameKind.CONTROL;

  return packet.id === undefined ? FrameKind.EVENT : FrameKind.REQUEST;
}

/** The kind of a reply packet: an error, a stream's last packet, or one of its items. */
export function replyKind(packet: { err?: unknown; isDisposed?: unknown }): FrameKind {
  if (packet.err !== undefined && packet.err !== null) return FrameKind.ERROR;

  return packet.isDisposed === true ? FrameKind.END : FrameKind.ITEM;
}

const encoder = new TextEncoder();

/**
 * One frame. A text payload makes a string (the socket encodes it as UTF-8 when it writes it);
 * a binary one, bytes.
 */
export function encodeNativeFrame(kind: FrameKind, payload: string): string;
export function encodeNativeFrame(kind: FrameKind, payload: Uint8Array): Uint8Array;
export function encodeNativeFrame(
  kind: FrameKind,
  payload: string | Uint8Array,
): string | Uint8Array;

export function encodeNativeFrame(
  kind: FrameKind,
  payload: string | Uint8Array,
): string | Uint8Array {
  if (typeof payload === 'string') return `${kind}${Buffer.byteLength(payload)}:${payload}`;

  const header = encoder.encode(`${kind}${payload.length}:`);
  const frame = new Uint8Array(header.length + payload.length);

  frame.set(header);
  frame.set(payload, header.length);

  return frame;
}

/** A frame as bytes, whatever its payload (the preamble and hello are sent as bytes). */
export const frameBytes = (frame: string | Uint8Array): Uint8Array =>
  typeof frame === 'string' ? encoder.encode(frame) : frame;

/**
 * Reads native frames from a byte stream: the peer's preamble first (once), then frames,
 * handed over as their kind and payload (the bytes it is in, from `start` to `end`: no view
 * is made per frame). Handles frames split over reads and several in one read; the reader can
 * stop between frames and resume later (backpressure). A payload is a
 * view into the buffer, valid until the next push().
 */
export class NativeFrameDecoder {
  private buffer: Uint8Array = new Uint8Array(0);
  private start = 0;
  private end = 0;
  private preambleRead = false;
  /** `buffer` is the last chunk itself, not a copy of ours. */
  private borrowed = false;

  constructor(private readonly maxLength: number) {}

  /** Something is buffered: a frame (or the preamble) is partly received, or frames wait. */
  get hasBuffered(): boolean {
    return this.end > this.start;
  }

  /** Buffer bytes; with `onFrame`, read the whole frames (see read()). Throws FrameError. */
  push(
    chunk: Uint8Array,
    onFrame?: (kind: number, bytes: Uint8Array, start: number, end: number) => boolean | void,
  ): void {
    this.append(chunk);

    if (onFrame) this.read(onFrame);
  }

  /**
   * Hand each whole buffered frame to `onFrame`, until one is incomplete or `onFrame` returns
   * false. Throws FrameError on a bad preamble or an oversized frame.
   */
  read(
    onFrame: (kind: number, bytes: Uint8Array, start: number, end: number) => boolean | void,
  ): void {
    try {
      if (!this.preambleRead && !this.readPreamble()) return;

      while (this.end > this.start) {
        const buffer = this.buffer;
        const at = this.start;
        const kind = buffer[at]! - ZERO;

        if (kind < 0 || kind > 9) throw new FrameError('Corrupted frame header');

        let length = 0;
        let i = at + 1;

        for (; i < this.end && buffer[i] !== COLON; i++) {
          const digit = buffer[i]! - ZERO;

          if (digit < 0 || digit > 9 || i - at >= MAX_HEADER)
            throw new FrameError('Corrupted frame header');

          length = length * 10 + digit;
        }

        if (i >= this.end) {
          if (i - at >= MAX_HEADER) throw new FrameError('Corrupted frame header');

          return;
        }

        if (i === at + 1) throw new FrameError('Corrupted frame header');

        if (length > this.maxLength)
          throw new FrameError(`Frame of ${length} bytes exceeds ${this.maxLength}`);

        const from = i + 1;

        if (this.end - from < length) return;

        this.start = from + length;

        if (onFrame(kind, buffer, from, from + length) === false) return;
      }
    } catch (error) {
      // Nothing after a bad frame can be trusted.
      this.start = this.end = 0;
      throw error;
    }
  }

  private readPreamble(): boolean {
    const have = Math.min(this.end - this.start, PREAMBLE.length);

    for (let i = 0; i < Math.min(have, MAGIC_LENGTH); i++)
      if (this.buffer[this.start + i] !== PREAMBLE[i])
        throw new FrameError('Not the native wire: bad preamble');

    if (have < PREAMBLE.length) return false;

    const version = this.buffer[this.start + MAGIC_LENGTH]!;

    if (version !== NATIVE_VERSION)
      throw new FrameError(
        `Native wire version ${version}; this side speaks version ${NATIVE_VERSION}`,
      );

    this.start += PREAMBLE.length;
    this.preambleRead = true;

    return true;
  }

  private append(chunk: Uint8Array): void {
    if (this.start === this.end) {
      // Nothing buffered: frames are read from the chunk itself, not copied. Bun hands each
      // read a buffer of its own, so it can be kept until the next push().
      // Kept as it is: wrapping it in a Buffer would make Bun create its ArrayBuffer.
      this.buffer = chunk;
      this.borrowed = true;
      this.start = 0;
      this.end = chunk.length;

      return;
    }

    if (this.borrowed) {
      // The rest of a borrowed chunk is copied before another is appended to it.
      const rest = this.buffer.subarray(this.start, this.end);

      this.buffer = Buffer.allocUnsafe(Math.max(rest.length + chunk.length, MIN_BUFFER));
      this.buffer.set(rest);
      this.borrowed = false;
      this.start = 0;
      this.end = rest.length;
    }

    if (this.end + chunk.length > this.buffer.length) {
      const used = this.end - this.start;
      const need = used + chunk.length;

      if (need > this.buffer.length) {
        const next = Buffer.allocUnsafe(Math.max(need, this.buffer.length * 2, MIN_BUFFER));

        next.set(this.buffer.subarray(this.start, this.end));
        this.buffer = next;
      } else this.buffer.copyWithin(0, this.start, this.end);

      this.start = 0;
      this.end = used;
    }

    this.buffer.set(chunk, this.end);
    this.end += chunk.length;
  }
}
