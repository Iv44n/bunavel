import { lstatSync } from 'node:fs';
import type { StaticFileInfo } from '../static/static-file-tag';
import { compressAsync } from './encoders';
import type { Encoding } from './interfaces/compression-options.interface';

/** The file suffix of each encoding's precompressed sibling. */
const SUFFIX: Record<Encoding, string> = { zstd: '.zst', br: '.br', gzip: '.gz', deflate: '' };

/** Sibling lookups remembered (per file version); cleared when full. */
const MAX_SIBLINGS = 10_000;

/** A static file's body in one encoding: a precompressed sibling on disk, or cached bytes. */
export type EncodedFile = { encoding: Encoding; body: Blob | Uint8Array };

/** 'small'-level jobs that run at once, so they leave room in the worker pool for requests. */
const MAX_JOBS = 2;
/** Jobs that may wait for a slot; past this, a file is compressed on a later request instead. */
const MAX_QUEUED = 256;
/** A file version evicted from the cache isn't compressed for it again before this many ms. */
const REJOB_COOLDOWN = 60_000;
/** Versions remembered as uncacheable, or as recently evicted; cleared when full. */
const MAX_REMEMBERED = 10_000;

/**
 * Static files in the encodings a client accepts: a precompressed sibling (`app.js.br`) when
 * one exists, else the file compressed once at the 'small' levels, in the background and off
 * the JavaScript thread, and kept in a memory cache bounded in bytes (least recently used
 * first out). Until that's done, requests get the file compressed at the per-request levels.
 * @internal
 */
export class StaticCompression {
  /** `${file}\0${mtimeMs}` → the encodings with a sibling, by encoding. */
  private readonly siblings = new Map<string, Partial<Record<Encoding, string>>>();
  private readonly cache = new Map<string, Uint8Array>();
  /** Keys with a job queued or running: one per file version and encoding. */
  private readonly jobs = new Set<string>();
  private readonly queue: Array<() => Promise<void>> = [];
  private active = 0;
  private bytes = 0;
  /** Versions whose small-level body wouldn't fit the cache: never compressed for it again. */
  private readonly uncacheable = new Set<string>();
  /** Evicted versions, with when: rescheduled only after REJOB_COOLDOWN. */
  private readonly evicted = new Map<string, number>();
  /** File versions whose compression failed, reported once each. */
  private readonly reported = new Set<string>();
  /** Resolvers waiting for the background work to finish (tests). */
  private idlers: Array<() => void> = [];

  constructor(
    private readonly options: {
      precompressed: boolean;
      cache: boolean;
      cacheSize: number;
      maxFileSize: number;
      levels: Record<Encoding, number>;
    },
  ) {}

  /**
   * The best encoded body for `accepted` (best first): a sibling in the first accepted encoding
   * that has one, else the cached body in the first accepted encoding. Undefined when there is
   * neither yet: the caller compresses it like any response, and the cache fills behind it.
   */
  encoded(f: StaticFileInfo, accepted: Encoding[]): EncodedFile | undefined {
    if (this.options.precompressed) {
      const found = this.siblingsOf(f);

      for (const enc of accepted) {
        const path = found[enc];

        if (path === undefined) continue;

        // Still there (one lstat, as the file itself gets): else look again next time.
        if (isPlainFile(path)) return { encoding: enc, body: Bun.file(path) };

        this.siblings.delete(`${f.file}\0${f.mtimeMs}`);
        break;
      }
    }

    if (!this.options.cache || this.options.cacheSize === 0 || f.size > this.options.maxFileSize)
      return undefined;

    const enc = accepted[0]!;
    const key = `${enc}\0${f.file}\0${f.size}\0${f.mtimeMs}`;
    const hit = this.cache.get(key);

    if (hit !== undefined) {
      // Most recently used goes last.
      this.cache.delete(key);
      this.cache.set(key, hit);

      return { encoding: enc, body: hit };
    }

    this.schedule(f, enc, key);

    return undefined;
  }

  /** Resolves once no background compression is queued or running. @internal */
  idle(): Promise<void> {
    if (this.active === 0 && this.queue.length === 0) return Promise.resolve();

    return new Promise((resolve) => this.idlers.push(resolve));
  }

  private schedule(f: StaticFileInfo, enc: Encoding, key: string): void {
    if (this.jobs.has(key) || this.queue.length >= MAX_QUEUED || this.uncacheable.has(key)) return;

    const out = this.evicted.get(key);

    if (out !== undefined) {
      if (performance.now() - out < REJOB_COOLDOWN) return;

      this.evicted.delete(key);
    }

    this.jobs.add(key);
    this.queue.push(async () => {
      let data: Uint8Array;

      try {
        data = await Bun.file(f.file).bytes();
      } catch {
        return void this.jobs.delete(key); // gone: requests keep compressing it themselves
      }

      try {
        // Changed while it was read: a later request starts again on the new version.
        if (data.byteLength !== f.size) return;

        this.store(key, await compressAsync(enc, data, this.options.levels[enc]));
      } catch (error) {
        // Not swallowed: a failing compressor is a bug worth seeing (once per file version).
        const version = `${f.file}\0${f.size}\0${f.mtimeMs}`;

        if (!this.reported.has(version)) {
          remember(this.reported, version);
          console.warn(`[bunavel] compression: couldn't compress ${f.file} (${enc}):`, error);
        }

        remember(this.uncacheable, key);
      } finally {
        this.jobs.delete(key);
      }
    });
    this.next();
  }

  private next(): void {
    while (this.active < MAX_JOBS && this.queue.length > 0) {
      const job = this.queue.shift()!;

      this.active++;
      void job().finally(() => {
        this.active--;
        this.next();

        if (this.active === 0 && this.queue.length === 0) {
          for (const resolve of this.idlers.splice(0)) resolve();
        }
      });
    }
  }

  private store(key: string, body: Uint8Array): void {
    // Too big to ever fit: remembered, so it isn't compressed at the small levels again.
    if (body.byteLength > this.options.cacheSize) return void remember(this.uncacheable, key);

    this.cache.set(key, body);
    this.bytes += body.byteLength;
    const now = performance.now();

    for (const [k, v] of this.cache) {
      if (this.bytes <= this.options.cacheSize) break;

      this.cache.delete(k);
      this.bytes -= v.byteLength;

      if (this.evicted.size >= MAX_REMEMBERED) this.evicted.clear();

      this.evicted.set(k, now);
    }
  }

  /**
   * The precompressed siblings of a file version. A sibling counts when it's a regular file
   * (not a symlink) at least as new as the file, so a stale `.br` left from an old build is
   * ignored.
   */
  private siblingsOf(f: StaticFileInfo): Partial<Record<Encoding, string>> {
    const key = `${f.file}\0${f.mtimeMs}`;
    let found = this.siblings.get(key);

    if (found !== undefined) return found;

    found = {};

    for (const enc of ['zstd', 'br', 'gzip'] as const) {
      const path = f.file + SUFFIX[enc];

      try {
        const st = lstatSync(path, { throwIfNoEntry: false });

        if (st?.isFile() && st.mtimeMs >= f.mtimeMs) found[enc] = path;
      } catch {
        // not there
      }
    }

    if (this.siblings.size >= MAX_SIBLINGS) this.siblings.clear();

    this.siblings.set(key, found);

    return found;
  }
}

function isPlainFile(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

/** Adds `key` to a bounded set (cleared when full). */
function remember(set: Set<string>, key: string): void {
  if (set.size >= MAX_REMEMBERED) set.clear();

  set.add(key);
}
