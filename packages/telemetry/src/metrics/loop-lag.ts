/** How often the lag is sampled, and how many samples are kept (a minute's worth). */
const INTERVAL_MS = 100;
const SAMPLES = 600;

/**
 * Event loop delay from an unref'd timer: each tick, how much later than asked it ran.
 * perf_hooks' monitorEventLoopDelay() measures it too, but costs about 3% of a busy
 * server's throughput in Bun; one timer every 100 ms costs nothing measurable. Reports
 * percentiles, mean and max over the last minute, in nanoseconds.
 */
export class LoopLag {
  private readonly samples = new Float64Array(SAMPLES);
  private count = 0;
  private next = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  start(): this {
    let expected = Bun.nanoseconds() + INTERVAL_MS * 1e6;

    const tick = () => {
      const now = Bun.nanoseconds();

      this.samples[this.next] = Math.max(0, now - expected);
      this.next = (this.next + 1) % SAMPLES;

      if (this.count < SAMPLES) this.count++;

      expected = now + INTERVAL_MS * 1e6;
      this.timer = setTimeout(tick, INTERVAL_MS);
      this.timer.unref?.();
    };

    this.timer = setTimeout(tick, INTERVAL_MS);
    this.timer.unref?.();

    return this;
  }

  stop(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);

    this.timer = undefined;
  }

  /** The kept samples, sorted (a copy). */
  private sorted(): Float64Array {
    return this.samples.slice(0, this.count).sort();
  }

  percentile(p: number): number {
    const s = this.sorted();

    return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! : 0;
  }

  get max(): number {
    let m = 0;

    for (let i = 0; i < this.count; i++) m = Math.max(m, this.samples[i]!);

    return m;
  }

  get mean(): number {
    let sum = 0;

    for (let i = 0; i < this.count; i++) sum += this.samples[i]!;

    return this.count ? sum / this.count : 0;
  }
}
