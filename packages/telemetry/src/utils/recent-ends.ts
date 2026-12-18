/**
 * Recently ended span ids and when they ended (Bun.nanoseconds()): those older than `maxAgeNs`,
 * or past `cap`, are forgotten (oldest first; a Map keeps insertion, so end, order). A collapse
 * run opened after its parent ended still knows it ended.
 */
export class RecentEnds {
  private readonly ends = new Map<string, number>();

  constructor(
    private readonly cap: number,
    private readonly maxAgeNs: number,
  ) {}

  note(spanId: string, at: number): void {
    this.ends.set(spanId, at);

    for (const [id, end] of this.ends) {
      if (this.ends.size <= this.cap && at - end < this.maxAgeNs) break;

      this.ends.delete(id);
    }
  }

  get(spanId: string): number | undefined {
    return this.ends.get(spanId);
  }
}
