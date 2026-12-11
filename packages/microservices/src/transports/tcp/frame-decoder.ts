import type { TextCodec } from '../../interfaces/codec.interface';
import { jsonCodec } from '../../wire/json-codec';

/** Longest length header, in characters (a string length never has more than 16 digits). */
const MAX_HEADER = 32;
const DIGITS = /^\d+$/;
/**
 * Appending to a string doesn't copy it: the engine keeps each appended read as a piece of
 * its own, at some 32 bytes on top of its text. A peer sending a byte per read would cost
 * 32x its frame, so the buffer is copied into one piece after this many reads, when the
 * pieces would cost more than the text.
 */
const MIN_READS_BEFORE_FLATTENING = 1024;
const APPENDED_READ_OVERHEAD = 32;

/** A frame that can't be parsed: the connection is closed. */
export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameError';
  }
}

/**
 * Reads the TCP framing of @nestjs/microservices, `<length>#<json>`, from a byte stream. The
 * length counts the JSON's characters (UTF-16 code units, JavaScript's `string.length`), not
 * bytes, so bytes are decoded as a UTF-8 stream first: a character split across reads is
 * completed by the next one. Handles packets split over reads and several packets in one read;
 * the reader can stop between frames and resume later (backpressure).
 */
export class FrameDecoder {
  private buffer = '';
  private length = -1;
  private reads = 0;
  private readonly decoder = new TextDecoder('utf-8');

  constructor(
    private readonly maxLength: number,
    /** What a frame's text is decoded with (JSON on the 'nest' wire). */
    private readonly codec: TextCodec = jsonCodec,
  ) {}

  /** Something is buffered: a frame is partly received, or frames wait to be read. */
  get hasBuffered(): boolean {
    return this.buffer.length > 0 || this.length !== -1;
  }

  /**
   * Buffer bytes, then read whole frames (see read()). Throws FrameError on bad input.
   * Without `onMessage`, frames stay buffered until read() is called.
   */
  push(chunk: Uint8Array, onMessage?: (message: unknown) => boolean | void): void {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    this.reads++;

    if (onMessage) this.read(onMessage);

    this.flattenIfFragmented();
  }

  /**
   * Hand each whole buffered frame to `onMessage`, until one is incomplete or `onMessage`
   * returns false (the rest stays buffered for the next read()). Throws FrameError.
   */
  read(onMessage: (message: unknown) => boolean | void): void {
    let pos = 0;
    const buffer = this.buffer;

    try {
      for (;;) {
        if (this.length === -1) {
          const hash = buffer.indexOf('#', pos);

          if (hash === -1) {
            if (buffer.length - pos > MAX_HEADER) throw new FrameError('Corrupted length header');

            return;
          }

          const header = buffer.slice(pos, hash);

          if (header.length > MAX_HEADER || !DIGITS.test(header))
            throw new FrameError('Corrupted length header');

          const length = Number(header);

          if (length > this.maxLength)
            throw new FrameError(`Frame of ${length} characters exceeds ${this.maxLength}`);

          this.length = length;
          pos = hash + 1;
        }

        if (buffer.length - pos < this.length) return;

        const json = buffer.slice(pos, pos + this.length);

        pos += this.length;
        this.length = -1;
        let message: unknown;

        try {
          message = this.codec.decode(json);
        } catch {
          throw new FrameError(
            `Invalid ${this.codec === jsonCodec ? 'JSON' : this.codec.name} in frame`,
          );
        }

        if (onMessage(message) === false) return;
      }
    } catch (error) {
      // Nothing after a bad frame can be trusted.
      this.buffer = '';
      this.length = -1;
      pos = 0;
      throw error;
    } finally {
      if (pos > 0) this.buffer = buffer === this.buffer ? buffer.slice(pos) : this.buffer;
    }
  }

  private flattenIfFragmented(): void {
    if (
      this.reads < MIN_READS_BEFORE_FLATTENING ||
      this.reads * APPENDED_READ_OVERHEAD < this.buffer.length
    )
      return;

    this.reads = 0;

    // Through UTF-16, which (unlike UTF-8) keeps a lone surrogate whose pair is still to come.
    if (this.buffer.length > 0)
      this.buffer = Buffer.from(this.buffer, 'utf16le').toString('utf16le');
  }
}

/** One frame: `<length>#<json>`, the length in characters (UTF-16 code units). */
export function encodeFrame(value: unknown): string {
  const json = JSON.stringify(value);

  return `${json.length}#${json}`;
}
