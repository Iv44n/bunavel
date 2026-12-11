import { type FSWatcher, statSync, watch } from 'node:fs';

/** The longest wait between attempts to watch a directory that is gone, in ms. */
const MAX_RETRY_MS = 30_000;

export interface CatalogWatcherOptions {
  root: string;
  /** Whether a changed path (relative to root) matters. */
  relevant(file: string): boolean;
  debounceMs: number;
  /** The first wait before watching again after a failure; doubles while it keeps failing. */
  retryMs: number;
  onChange(): void;
  onError?(error: Error): void;
}

/**
 * A recursive fs.watch on the catalogs, debounced. A watcher that breaks, or whose directory
 * is deleted, is closed (its listeners removed) and started again with exponential backoff,
 * reporting the failure once until it works again; the restart reloads, since changes made
 * meanwhile went unseen. Watchers and timers are unref'd.
 */
export class CatalogWatcher {
  private watcher: FSWatcher | undefined;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** Checks the directory is still the one watched: fs.watch reports nothing when it is deleted. */
  private check: ReturnType<typeof setInterval> | undefined;
  private delay: number;
  private failing = false;
  private closed = false;

  constructor(private readonly options: CatalogWatcherOptions) {
    this.delay = options.retryMs;
    this.start(false);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.debounce);
    clearTimeout(this.retry);
    this.stop();
  }

  private start(reload: boolean): void {
    if (this.closed) return;

    const { root } = this.options;

    try {
      const ino = statSync(root).ino;
      const watcher = watch(root, { recursive: true }, (_event, file) => {
        if (this.options.relevant(file === null ? '' : String(file))) this.changed();
      });

      watcher.unref();
      watcher.on('error', (error: Error) => this.fail(error));
      this.watcher = watcher;
      // Deleted or replaced (a new inode): this watch is deaf from then on.
      this.check = setInterval(
        () => {
          let current: number | undefined;

          try {
            current = statSync(root, { throwIfNoEntry: false })?.ino;
          } catch (error) {
            // EACCES, EIO...: treated like a broken watch, never thrown from the timer.
            return this.fail(error as Error);
          }

          if (current !== ino) this.fail(new Error(`${root} was deleted or replaced`));
        },
        Math.max(this.options.retryMs, 250),
      );
      this.check.unref();
    } catch (error) {
      return this.fail(error as Error);
    }

    if (this.failing) {
      this.failing = false;
      this.delay = this.options.retryMs;
    }

    if (reload) this.changed();
  }

  private changed(): void {
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.options.onChange(), this.options.debounceMs);
    this.debounce.unref();
  }

  private fail(error: Error): void {
    this.stop();

    if (this.closed) return;

    if (!this.failing) {
      this.failing = true;
      this.options.onError?.(error);
    }

    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.start(true), this.delay);
    this.retry.unref();
    this.delay = Math.min(this.delay * 2, MAX_RETRY_MS);
  }

  private stop(): void {
    clearInterval(this.check);
    this.check = undefined;
    const watcher = this.watcher;

    this.watcher = undefined;

    if (!watcher) return;

    watcher.removeAllListeners();
    // A closed watcher can still emit 'error': keep a no-op listener so it isn't thrown.
    watcher.on('error', () => {});
    watcher.close();
  }
}
