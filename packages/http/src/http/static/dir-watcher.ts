import { type FSWatcher, statSync, watch } from 'node:fs';
import { basename, dirname } from 'node:path';

/** After the watch fails to start (or breaks), how long before ensure() tries again. */
export const WATCH_RETRY_MS = 5000;

/**
 * Mutable only so tests can shorten it. fs.watch() reports nothing until the OS event stream
 * is up (on macOS, FSEvents starts asynchronously), so a change made just after a tree watch
 * starts can be lost: `settleMs` after each start, listeners are told of a change anyway.
 * @internal
 */
export const WATCH_TIMING = { settleMs: 1000 };

/**
 * Change notifications for one useStaticAssets() directory: a recursive fs.watch() on its
 * resolved root, plus a watch on the configured path's parent, which sees the path itself
 * being replaced (an atomic symlink deploy: `ln -sfn release-2 public`). Listeners are told
 * of every change, of the root moving, and of the watcher failing (after which `active` is
 * false, `failure` says why, and callers must not trust what they cached). A watch that
 * can't start (out of inotify watches) is retried at most every WATCH_RETRY_MS. Each start
 * is followed by one change notice after WATCH_TIMING.settleMs, for what happened before the
 * watch was reporting. Watchers and timers are unref'd.
 * @internal
 */
export class DirWatcher {
  private tree: FSWatcher | undefined;
  private parent: FSWatcher | undefined;
  private watchedRoot: string | undefined;
  private failedAt = Number.NEGATIVE_INFINITY;
  private reason: string | undefined;
  private readonly listeners = new Set<() => void>();
  private settle: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(private readonly dir: string) {}

  /** A working watcher is reporting changes under `root`. */
  get active(): boolean {
    return this.tree !== undefined;
  }

  /** The resolved root being watched, if any. */
  get root(): string | undefined {
    return this.watchedRoot;
  }

  /** Why the last watch failed to start or broke; undefined once one works again. */
  get failure(): string | undefined {
    return this.reason;
  }

  /** Calls `fn` on every change; returns the unsubscribe. */
  on(fn: () => void): () => void {
    this.listeners.add(fn);

    return () => this.listeners.delete(fn);
  }

  /** Watches `root` (the directory, resolved). A different root than before restarts the watch. */
  ensure(root: string): void {
    if (this.closed || (this.tree && this.watchedRoot === root)) return;

    if (performance.now() - this.failedAt < WATCH_RETRY_MS) return;

    const moved = this.watchedRoot !== undefined && this.watchedRoot !== root;

    this.stop();
    this.watchedRoot = root;

    try {
      // A root deleted (and maybe recreated) leaves this watch deaf: drop it, so the next
      // lookup starts a new one and nothing is cached meanwhile.
      const ino = statSync(root).ino;
      const tree = watch(root, { recursive: true }, () => {
        if (statSync(root, { throwIfNoEntry: false })?.ino !== ino) this.drop(tree);
        else this.emit();
      });

      tree.on('error', (error: Error) => this.drop(tree, error.message));
      tree.on('close', () => this.drop(tree, 'the watch closed'));
      tree.unref();
      this.tree = tree;
      this.reason = undefined;
      clearTimeout(this.settle);
      this.settle = setTimeout(() => {
        this.settle = undefined;

        if (this.tree === tree) this.emit();
      }, WATCH_TIMING.settleMs);
      this.settle.unref();
    } catch (error) {
      // Gone (the parent watch reports its return) or no watcher (out of inotify watches).
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.failed(error);
    }

    try {
      const name = basename(this.dir);
      const parent = watch(dirname(this.dir), (_event, file) => {
        if (file === null || file === name) this.emit();
      });

      parent.on('error', () => parent.close());
      parent.unref();
      this.parent = parent;
    } catch {
      // Best effort: uncached lookups still notice a moved root.
    }

    if (moved) this.emit();
  }

  close(): void {
    this.closed = true;
    this.stop();
    this.listeners.clear();
  }

  /**
   * The tree watch stopped reporting: drop it (the parent watch stays, to report the
   * directory's return). With a reason it broke, so a new watch waits WATCH_RETRY_MS;
   * without one the root was replaced, and the next ensure() watches the new one.
   */
  private drop(tree: FSWatcher, reason?: string): void {
    if (this.tree !== tree) return;

    this.tree = undefined;
    tree.close();

    if (reason !== undefined) this.failed(new Error(reason));

    this.emit();
  }

  private failed(error: unknown): void {
    this.failedAt = performance.now();
    this.reason = error instanceof Error ? error.message : String(error);
  }

  private stop(): void {
    clearTimeout(this.settle);
    this.settle = undefined;
    const tree = this.tree;

    this.tree = undefined;
    tree?.close();
    this.parent?.close();
    this.parent = undefined;
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}
