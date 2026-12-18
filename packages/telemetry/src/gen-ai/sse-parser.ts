import { MAX_EVENT_CHARS } from './gen-ai.constants';

/**
 * Server-sent events from chunks of bytes, as they arrive: each complete event's `event:`
 * name and `data:` lines go to `onEvent`. Only new text is searched for line ends, and the
 * pieces of an unfinished line are kept in a list joined once when it ends, so the work is
 * linear in the input however it is chunked. A line or event longer than MAX_EVENT_CHARS is
 * skipped rather than held.
 */
export class SseParser {
  private readonly decoder = new TextDecoder();
  /** The unfinished line's pieces. */
  private pieces: string[] = [];
  private piecesLength = 0;
  /** The unfinished line is past the limit: it is dropped when it ends. */
  private lineTooLong = false;
  /** The last chunk ended with `\r`: a `\n` starting the next one belongs to it. */
  private skipLf = false;
  private name: string | undefined;
  private data: string[] = [];
  private dataLength = 0;
  /** In an oversized event: dropped until the next blank line. */
  private skipping = false;

  constructor(private readonly onEvent: (name: string | undefined, data: string) => void) {}

  push(bytes: Uint8Array): void {
    this.feed(this.decoder.decode(bytes, { stream: true }));
  }

  /** The stream ended: an event without its final blank line is dispatched too. */
  end(): void {
    this.feed(`${this.decoder.decode()}\n\n`);
  }

  private feed(text: string): void {
    let start = 0;

    if (this.skipLf && text.length > 0) {
      if (text.charCodeAt(0) === 10) start = 1;

      this.skipLf = false;
    }

    let lf = text.indexOf('\n', start);
    let cr = text.indexOf('\r', start);

    while (lf !== -1 || cr !== -1) {
      const end = lf === -1 ? cr : cr === -1 ? lf : Math.min(lf, cr);

      this.endLine(text.slice(start, end));

      if (end === cr) {
        if (end + 1 === text.length) this.skipLf = true;

        start = text.charCodeAt(end + 1) === 10 ? end + 2 : end + 1;
      } else {
        start = end + 1;
      }

      // Each terminator's next position is looked up only once it is passed.
      if (lf !== -1 && lf < start) lf = text.indexOf('\n', start);

      if (cr !== -1 && cr < start) cr = text.indexOf('\r', start);
    }

    if (start < text.length) this.addPiece(text.slice(start));
  }

  private addPiece(piece: string): void {
    if (this.lineTooLong) return;

    this.piecesLength += piece.length;

    if (this.piecesLength > MAX_EVENT_CHARS) {
      this.lineTooLong = true;
      this.pieces = [];

      return;
    }

    this.pieces.push(piece);
  }

  private endLine(last: string): void {
    const tooLong = this.lineTooLong || this.piecesLength + last.length > MAX_EVENT_CHARS;
    const line = this.pieces.length > 0 && !tooLong ? this.pieces.join('') + last : last;

    this.pieces = [];
    this.piecesLength = 0;
    this.lineTooLong = false;

    if (tooLong) {
      // The event it belonged to is incomplete: skip the rest of it.
      this.skipping = true;
      this.data = [];

      return;
    }

    this.line(line);
  }

  private line(line: string): void {
    if (line === '') {
      if (!this.skipping && this.data.length > 0) this.onEvent(this.name, this.data.join('\n'));

      this.name = undefined;
      this.data = [];
      this.dataLength = 0;
      this.skipping = false;

      return;
    }

    if (this.skipping || line.startsWith(':')) return;

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);

    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') this.name = value;
    else if (field === 'data') {
      this.dataLength += value.length;

      if (this.dataLength > MAX_EVENT_CHARS) {
        this.skipping = true;
        this.data = [];

        return;
      }

      this.data.push(value);
    }
  }
}
