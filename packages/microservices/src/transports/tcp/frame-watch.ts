/**
 * Drops a peer that holds a frame half-sent, as Nest's JsonSocket does: one that stays silent
 * mid-frame for `idle` ms (`incompleteMessageTimeout`), or whose frame isn't complete
 * `deadline` ms after it began however steadily it trickles in (`messageReceiveTimeout`).
 * While reading is paused for backpressure the peer isn't held to either. One lazy timer per
 * connection, armed only while a frame is incomplete and re-armed when it fires early.
 */
export class FrameWatch {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastRead = 0;
  private frameStart = 0;
  private stalled = false;
  private stopped = false;

  constructor(
    private readonly idle: number,
    private readonly deadline: number,
    private readonly onTimeout: (what: string) => void,
  ) {}

  /**
   * After each read: whether bytes are still buffered, whether reading is paused, and
   * whether a frame completed (the one now buffered, if any, began during this read).
   */
  update(buffered: boolean, paused: boolean, completed: boolean): void {
    if (this.stopped) return;
    if (!buffered) {
      this.frameStart = 0;
      this.stalled = false;
      return;
    }
    const now = Date.now();
    if (paused) {
      this.stalled = true;
      return;
    }
    if (this.stalled || completed || this.frameStart === 0) this.frameStart = now;
    this.stalled = false;
    this.lastRead = now;
    if (!this.timer) this.arm(this.next(now) - now);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private next(now: number): number {
    const idle = this.idle > 0 ? this.lastRead + this.idle : Infinity;
    const deadline = this.deadline > 0 ? this.frameStart + this.deadline : Infinity;
    return Math.min(idle, deadline, now + 2 ** 30);
  }

  private arm(ms: number): void {
    if (this.idle <= 0 && this.deadline <= 0) return;
    this.timer = setTimeout(() => this.check(), Math.max(ms, 0));
    this.timer.unref?.();
  }

  private check(): void {
    this.timer = undefined;
    if (this.stopped || this.frameStart === 0) return;
    const now = Date.now();
    if (this.stalled) return this.arm(this.idle > 0 ? this.idle : this.deadline);
    if (this.idle > 0 && now - this.lastRead >= this.idle)
      return this.onTimeout(
        `no data for ${this.idle}ms in the middle of a frame (incompleteMessageTimeout)`,
      );
    if (this.deadline > 0 && now - this.frameStart >= this.deadline)
      return this.onTimeout(
        `a frame took over ${this.deadline}ms to arrive (messageReceiveTimeout)`,
      );
    this.arm(this.next(now) - now);
  }
}
