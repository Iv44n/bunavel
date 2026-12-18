import type { SpanData } from '../interfaces/span-data.interface';

/**
 * Hands the spans the collapse stage makes or held (summaries, released candidates) to the
 * next processor within its queue headroom, so a burst of summaries never overflows it: the
 * rest waits here, oldest first, for the next drain. Past `cap` a span goes on anyway, and the
 * processor counts what it drops, so memory stays bounded.
 */
export class CollapseOutbox {
  private readonly held: SpanData[] = [];

  constructor(
    private readonly next: (span: SpanData) => void,
    /** How many spans the next processor can take now. */
    private readonly room: () => number,
    private readonly cap: number,
  ) {}

  send(span: SpanData): void {
    if (this.held.length === 0 && this.room() > 0) this.next(span);
    else if (this.held.length >= this.cap) this.next(span);
    else this.held.push(span);
  }

  /** Sends what waits, within the headroom (`all`: everything); whether it emptied. */
  drain(all = false): boolean {
    const n = all ? this.held.length : Math.min(this.held.length, Math.max(0, this.room()));

    if (n > 0) for (const span of this.held.splice(0, n)) this.next(span);

    return this.held.length === 0;
  }

  /** Forgets what waits (the next processor is closed); how many there were. */
  discard(): number {
    return this.held.splice(0).length;
  }

  get waiting(): number {
    return this.held.length;
  }
}
