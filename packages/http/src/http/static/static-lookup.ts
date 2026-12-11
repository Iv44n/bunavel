import { readdir, realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { DirWatcher } from './dir-watcher';

/** What a static path resolved to. @internal */
export type StaticTarget =
  | { kind: 'file'; file: string; type: string; size: number; mtimeMs: number }
  | { kind: 'redirect' };

/** How long a cached lookup is trusted even if no change event arrives (events can be lost). */
const TTL_MS = 2000;
/** Longer paths are looked up every time: cached keys must not pin much memory. */
const MAX_KEY = 256;
/** Cached hits and misses, each bounded (misses are attacker-chosen paths). */
const MAX_HITS = 10_000;
const MAX_MISSES = 1_000;

type Entry = { at: number; target: StaticTarget | undefined };

/**
 * Resolves decoded path segments to a file under `dir`, refusing symlinks that lead out of
 * it or onto a dotfile, and names that only match on a case-insensitive filesystem. Results
 * (misses included) are cached while the directory's watcher reports no change, and at most
 * TTL_MS; without a working watcher nothing is cached. Every uncached lookup resolves the
 * directory again, so a root re-pointed by a deploy restarts the watch. Embedded files never
 * change, so their lookups are cached for good.
 * @internal
 */
export class StaticLookup {
  private readonly hits = new Map<string, Entry>();
  private readonly misses = new Map<string, Entry>();
  /** Bumped on every change, so a lookup that raced one isn't cached. */
  private epoch = 0;
  /** Directory listings for the exact-name check, trusted for a second and only on a hit. */
  private readonly listings = new Map<string, { at: number; names: Set<string> }>();

  constructor(
    private readonly dir: string,
    private readonly embedded: boolean,
    private readonly watcher: DirWatcher | undefined,
  ) {
    watcher?.on(() => this.invalidate());
  }

  /** A cached result: a target, null for a cached miss, undefined when not cached. */
  cached(key: string): StaticTarget | null | undefined {
    const hit = this.hits.get(key) ?? this.misses.get(key);

    if (hit === undefined) return undefined;

    if (!this.embedded && Date.now() - hit.at > TTL_MS) {
      this.forget(key);

      return undefined;
    }

    return hit.target ?? null;
  }

  /** Drops one cached result (the file it named has changed). */
  forget(key: string): void {
    this.hits.delete(key);
    this.misses.delete(key);
  }

  async lookup(
    key: string,
    names: string[],
    trailingSlash: boolean,
  ): Promise<StaticTarget | undefined> {
    const epoch = this.epoch;
    let root: string;

    try {
      // Embedded files have no symlinks to resolve, and Bun's realpath() fails on them.
      root = this.embedded ? this.dir : await realpath(this.dir);
    } catch {
      return undefined; // not cached: the directory may be created later
    }

    this.watcher?.ensure(root);
    const target = await this.find(root, names, trailingSlash).catch(() => undefined);
    const cacheable =
      this.embedded || (this.watcher?.active === true && this.watcher.root === root);

    if (cacheable && epoch === this.epoch && key.length <= MAX_KEY) {
      const map = target === undefined ? this.misses : this.hits;

      if (map.size >= (target === undefined ? MAX_MISSES : MAX_HITS)) map.clear();

      map.set(key, { at: Date.now(), target });
    }

    return target;
  }

  private invalidate(): void {
    this.epoch++;
    this.hits.clear();
    this.misses.clear();
    this.listings.clear();
  }

  private async find(
    root: string,
    decoded: string[],
    trailingSlash: boolean,
  ): Promise<StaticTarget | undefined> {
    // Inside the directory, and no dotfile on the way (a symlink may point at one).
    const inside = (p: string) =>
      (p === root || p.startsWith(root + sep)) &&
      !p
        .slice(root.length + 1)
        .split(sep)
        .some((part) => part.startsWith('.'));
    const real = (p: string) => (this.embedded ? Promise.resolve(p) : realpath(p));
    const names = decoded.filter((n) => n !== '');
    let requested = resolve(root, ...names);
    let file = await real(requested);

    if (!(await this.exactNames(root, names)) || !inside(file)) return undefined;

    let info = await stat(file);

    if (info.isDirectory()) {
      if (!trailingSlash) return { kind: 'redirect' };

      requested = resolve(requested, 'index.html');
      file = await real(requested);

      if (!(await this.exactNames(root, [...names, 'index.html'])) || !inside(file)) {
        return undefined;
      }

      info = await stat(file);
    } else if (trailingSlash) {
      return undefined; // a file never has a trailing slash
    }

    if (!info.isFile()) return undefined;

    // From the name requested, not a symlink target's ('data.json' → 'data.abc').
    const type = Bun.file(requested).type;

    return { kind: 'file', file, type, size: info.size, mtimeMs: info.mtimeMs };
  }

  /**
   * Every segment must match a real name exactly: on a case-insensitive filesystem (macOS,
   * Windows, a mounted volume, casefold dirs) '/PRIVATE/x' would otherwise open 'private/x'
   * while middleware matched case-sensitively. Byte-exact, so an NFD/NFC respelling can't
   * dodge a non-ASCII middleware pattern either.
   */
  private async exactNames(dir: string, names: string[]): Promise<boolean> {
    let at = dir;

    for (const name of names) {
      if (!(await this.has(at, name))) return false;

      at = resolve(at, name);
    }

    return true;
  }

  private async has(dir: string, name: string): Promise<boolean> {
    const cached = this.listings.get(dir);

    // Only a positive hit is trusted: a miss re-reads, so a file written a moment ago is found.
    if (cached && Date.now() - cached.at <= 1000 && cached.names.has(name)) return true;

    const fresh = { at: Date.now(), names: new Set(await readdir(dir)) };

    if (this.listings.size > 1000) this.listings.clear();

    this.listings.set(dir, fresh);

    return fresh.names.has(name);
  }
}
