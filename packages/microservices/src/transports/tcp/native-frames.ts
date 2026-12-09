import { FrameError } from './frame-decoder';

/**
 * The native TCP framing. A connection opens with a preamble from each side, `\0BNV` and the
 * wire version, then a hello frame; after that, frames:
 *
 *   u32 big-endian length (of what follows) | u8 kind | payload (codec-encoded)
 *
 * Lengths count bytes, so frames are cut without decoding text, and a binary codec's payload
 * passes through untouched. The first byte, `\0`, can't start a frame of the 'nest' wire (a
 * decimal length), so a server tells the wires apart on it.
 */
export const PREAMBLE = Uint8Array.of(0x00, 0x42, 0x4e, 0x56, 0x01);
const MAGIC_LENGTH = 4;
/** The native wire version, the preamble's last byte. */
export const NATIVE_VERSION = 1;
const HEADER = 5;
const MIN_BUFFER = 4096;
/** A read buffer larger than this is let go once empty. */
const KEEP_BUFFER = 1024 * 1024;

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

/** One frame: its header, then `payload` (text as UTF-8). */
export function encodeNativeFrame(kind: FrameKind, payload: string | Uint8Array): Uint8Array {
  const size = typeof payload === 'string' ? Buffer.byteLength(payload) : payload.length;
  const frame = new Uint8Array(HEADER + size);
  new DataView(frame.buffer).setUint32(0, size + 1);
  frame[4] = kind;
  if (typeof payload === 'string') encoder.encodeInto(payload, frame.subarray(HEADER));
  else frame.set(payload, HEADER);
  return frame;
}

/**
 * Reads native frames from a byte stream: the peer's preamble first (once), then frames,
 * handed over as their kind and payload. Handles frames split over reads and several in one
 * read; the reader can stop between frames and resume later (backpressure). A payload is a
 * view into the buffer, valid until the next push().
 */
export class NativeFrameDecoder {
  private buffer = new Uint8Array(0);
  private start = 0;
  private end = 0;
  private preambleRead = false;

  constructor(private readonly maxLength: number) {}

  /** Something is buffered: a frame (or the preamble) is partly received, or frames wait. */
  get hasBuffered(): boolean {
    return this.end > this.start;
  }

  /** Buffer bytes; with `onFrame`, read the whole frames (see read()). Throws FrameError. */
  push(chunk: Uint8Array, onFrame?: (kind: number, payload: Uint8Array) => boolean | void): void {
    this.append(chunk);
    if (onFrame) this.read(onFrame);
  }

  /**
   * Hand each whole buffered frame to `onFrame`, until one is incomplete or `onFrame` returns
   * false. Throws FrameError on a bad preamble or an oversized frame.
   */
  read(onFrame: (kind: number, payload: Uint8Array) => boolean | void): void {
    try {
      if (!this.preambleRead && !this.readPreamble()) return;
      while (this.end - this.start >= HEADER) {
        const view = new DataView(this.buffer.buffer, this.buffer.byteOffset + this.start);
        const length = view.getUint32(0);
        if (length === 0) throw new FrameError('Frame without a kind');
        if (length - 1 > this.maxLength)
          throw new FrameError(`Frame of ${length - 1} bytes exceeds ${this.maxLength}`);
        if (this.end - this.start < 4 + length) return;
        const kind = this.buffer[this.start + 4]!;
        const payload = this.buffer.subarray(this.start + HEADER, this.start + 4 + length);
        this.start += 4 + length;
        if (onFrame(kind, payload) === false) return;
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
      this.start = this.end = 0;
      // A large frame's room isn't kept once it is read.
      if (this.buffer.length > KEEP_BUFFER) this.buffer = new Uint8Array(0);
    }
    if (this.end + chunk.length > this.buffer.length) {
      const used = this.end - this.start;
      const need = used + chunk.length;
      if (need > this.buffer.length) {
        const next = new Uint8Array(Math.max(need, this.buffer.length * 2, MIN_BUFFER));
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
