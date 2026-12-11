/**
 * When the native static routes are rebuilt. Mutable only so tests can shorten the resync.
 * @internal
 */
export const REBUILD_TIMING = {
  /** A change waits this long, so a burst of changes is one rebuild. */
  debounceMs: 50,
  /** Rebuilds start at most once per this many times the last one's duration... */
  rateFactor: 10,
  /** ...but never further apart than this, however long the last one took. */
  maxSpacingMs: 2000,
  /** The backstop for lost events: how often the registered files are checked against the disk. */
  resyncMs: 30_000,
  /**
   * How often the registered files and directories are lstat'ed: a file swapped for a symlink
   * (no longer a regular file), or under a directory that is gone or became a symlink, loses
   * its native route at once, without waiting for the watcher. A size or mtime change only
   * schedules a rebuild.
   */
  guardMs: 1000,
};

/**
 * Runs `rebuild` after changes, without letting a stream of them put it off: the first
 * change arms the timer and later ones are absorbed until it fires (a log appended every
 * millisecond can't starve it). Rebuilds start no sooner than `rateFactor` times the last
 * one's duration apart (capped at `maxSpacingMs`), so a large directory under churn doesn't
 * spend all its time rescanning; a change during a rebuild schedules one more after it.
 * Every `guardMs`, `guard` runs a quick check of the native files; every `resyncMs`, `resync`
 * checks the disk for drift a lost event hid (and calls schedule() if it finds any). Timers
 * are unref'd.
 * @internal
 */
export class RebuildScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private guardInterval: ReturnType<typeof setInterval> | undefined;
  private lastStart = Number.NEGATIVE_INFINITY;
  private lastDuration = 0;

  constructor(
    private readonly rebuild: () => void,
    private readonly resync: () => void,
    private readonly guard: () => void = () => {},
  ) {}

  /** A change happened: rebuild soon, unless a rebuild is already pending. */
  schedule(): void {
    if (this.timer !== undefined) return;

    const { debounceMs, rateFactor, maxSpacingMs } = REBUILD_TIMING;
    const spacing = Math.max(debounceMs, Math.min(rateFactor * this.lastDuration, maxSpacingMs));
    const delay = Math.max(debounceMs, this.lastStart + spacing - performance.now());

    this.timer = setTimeout(() => this.run(), delay);
    this.timer.unref();
  }

  /** Starts the checks against the disk (once): the guard every `guardMs`, the resync every `resyncMs`. */
  startResync(): void {
    if (this.interval !== undefined) return;

    this.interval = setInterval(() => this.resync(), REBUILD_TIMING.resyncMs);
    this.interval.unref();
    this.guardInterval = setInterval(() => this.guard(), REBUILD_TIMING.guardMs);
    this.guardInterval.unref();
  }

  close(): void {
    clearTimeout(this.timer);
    clearInterval(this.interval);
    clearInterval(this.guardInterval);
    this.timer = undefined;
    this.interval = undefined;
    this.guardInterval = undefined;
  }

  private run(): void {
    // Cleared first: a change reported while rebuilding (or by it) arms the next one.
    this.timer = undefined;
    const start = performance.now();

    this.lastStart = start;

    try {
      this.rebuild();
    } finally {
      this.lastDuration = performance.now() - start;
    }
  }
}
