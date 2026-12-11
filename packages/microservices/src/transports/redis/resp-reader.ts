/** A RESP value as the pattern subscriber reads it. */
export type RespValue = string | number | null | RespError | RespOversized | RespValue[];

/** An error reply (`-ERR ...`): a value, not a thrown error. */
export class RespError {
  constructor(readonly message: string) {}
}

/** A bulk string over the size limit: its bytes were skipped, not kept. */
export class RespOversized {
  constructor(readonly size: number) {}
}

/** The stream from Redis can't be parsed: the connection is dropped. */
export class RespProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RespProtocolError';
  }
}

const CR = 13;
const LF = 10;
/** Longest header line (`$<length>`, `*<count>`, a status) accepted. */
const MAX_LINE = 64 * 1024;
/** Deepest nesting of arrays accepted (a subscriber's replies are one level deep). */
const MAX_DEPTH = 8;
/** Most elements an array may announce (a subscriber's replies have 3 or 4). */
const MAX_ELEMENTS = 1024;
/** What an element costs the frame's budget beyond its bytes (its place in an array). */
const ELEMENT_COST = 16;

interface OpenArray {
  items: RespValue[];
  left: number;
}

/**
 * Reads RESP2 replies (and RESP3 push frames, `>`) from a byte stream, as a state machine:
 * a frame split across chunks is resumed where it stopped, several frames in one chunk are
 * all read, and no byte is read twice. Memory is bounded whatever Redis sends: a header
 * line by 64 KiB, an array by its element count and nesting, and one frame (its lines,
 * elements and the bulk strings it keeps) by `maxBytes` in all. A bulk string past that is
 * skipped as it arrives and read as a RespOversized, so one oversized message doesn't cost
 * the connection; a frame too big in its other parts is an error.
 */
export class RespReader {
  private line: number[] = [];
  private readonly stack: OpenArray[] = [];
  /** A bulk string being read: its bytes (null while skipping one too big), how many in. */
  private bulk: { bytes: Uint8Array | null; size: number; at: number } | undefined;
  /** What the frame being read holds: its lines and kept bulk strings, and its elements. */
  private held = 0;
  private readonly decoder = new TextDecoder();

  constructor(private readonly maxBytes: number) {}

  /** Bytes held for a frame not complete yet. */
  get buffered(): number {
    return this.line.length + (this.bulk?.bytes ? this.bulk.at : 0);
  }

  /** Read `chunk`, handing every complete value to `onValue`, in order. */
  push(chunk: Uint8Array, onValue: (value: RespValue) => void): void {
    let i = 0;

    while (i < chunk.length) {
      if (this.bulk) {
        i = this.readBulk(chunk, i, onValue);
        continue;
      }

      const byte = chunk[i++]!;

      this.line.push(byte);

      if (byte !== LF) {
        if (this.line.length > MAX_LINE) throw new RespProtocolError('a header line too long');

        continue;
      }

      if (this.line.length < 2 || this.line[this.line.length - 2] !== CR) continue;

      const header = this.line;

      this.line = [];
      this.header(header, onValue);
    }
  }

  private header(line: number[], onValue: (value: RespValue) => void): void {
    // Every line and element counts against the frame's budget, not only bulk strings: a
    // frame of nested arrays or simple strings can't be skipped, so past it is an error.
    this.held += line.length + ELEMENT_COST;

    if (this.held > this.maxBytes + MAX_LINE)
      throw new RespProtocolError(`a reply over ${this.maxBytes} bytes`);

    const type = line[0];
    const text = this.decoder.decode(new Uint8Array(line.slice(1, -2)));

    switch (type) {
      case 0x2b: // + simple string
        return this.done(text, onValue);
      case 0x2d: // - error
        return this.done(new RespError(text), onValue);
      case 0x3a: // : integer
        return this.done(integer(text), onValue);
      case 0x5f: // _ null (RESP3)
        return this.done(null, onValue);

      case 0x24: {
        // $ bulk string
        const size = integer(text);

        if (size < 0) return this.done(null, onValue);

        const keep = this.held + size <= this.maxBytes;

        if (keep) this.held += size;

        this.bulk = { bytes: keep ? new Uint8Array(size) : null, size, at: 0 };

        return;
      }

      case 0x2a: // * array

      case 0x3e: {
        // > push (RESP3)
        const count = integer(text);

        if (count < 0) return this.done(null, onValue);

        if (count > MAX_ELEMENTS) throw new RespProtocolError(`an array of ${count} elements`);

        if (this.stack.length >= MAX_DEPTH) throw new RespProtocolError('arrays nested too deep');

        if (count === 0) return this.done([], onValue);

        this.stack.push({ items: [], left: count });

        return;
      }

      default:
        throw new RespProtocolError(`an unknown reply type (byte ${type})`);
    }
  }

  /** Reads (or skips) a bulk string's bytes and its CRLF from `chunk` at `i`. */
  private readBulk(chunk: Uint8Array, i: number, onValue: (value: RespValue) => void): number {
    const bulk = this.bulk!;
    const take = Math.min(bulk.size + 2 - bulk.at, chunk.length - i);
    // The string's own bytes (copied, or skipped), then its CRLF.
    const data = Math.max(0, Math.min(take, bulk.size - bulk.at));

    if (bulk.bytes && data > 0) bulk.bytes.set(chunk.subarray(i, i + data), bulk.at);

    for (let k = data; k < take; k++)
      if (chunk[i + k] !== (bulk.at + k === bulk.size ? CR : LF))
        throw new RespProtocolError('a bulk string not ended by CRLF');

    bulk.at += take;

    if (bulk.at === bulk.size + 2) {
      this.bulk = undefined;
      this.done(
        bulk.bytes ? this.decoder.decode(bulk.bytes) : new RespOversized(bulk.size),
        onValue,
      );
    }

    return i + take;
  }

  /** A value is complete: into the array being read, or out. */
  private done(value: RespValue, onValue: (value: RespValue) => void): void {
    let complete = value;

    for (;;) {
      const open = this.stack.at(-1);

      if (!open) {
        this.held = 0;

        return onValue(complete);
      }

      open.items.push(complete);

      if (--open.left > 0) return;

      this.stack.pop();
      complete = open.items;
    }
  }
}

function integer(text: string): number {
  if (!/^-?\d{1,16}$/.test(text))
    throw new RespProtocolError(`not an integer: ${text.slice(0, 32)}`);

  return Number(text);
}

/** A command as RESP: an array of bulk strings. */
export function encodeCommand(args: readonly string[]): Uint8Array {
  const encoder = new TextEncoder();
  const parts = args.map((a) => encoder.encode(a));
  let head = `*${parts.length}\r\n`;
  const chunks: Uint8Array[] = [];

  for (const part of parts) {
    head += `$${part.length}\r\n`;
    chunks.push(encoder.encode(head), part);
    head = '\r\n';
  }

  chunks.push(encoder.encode(head));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;

  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }

  return out;
}
