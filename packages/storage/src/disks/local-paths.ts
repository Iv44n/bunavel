import type { Stats } from 'node:fs';
import { mkdir, realpath, rename, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { LOCAL_INTERNAL_DIR, STALE_TMP_MS } from '../storage.constants';
import { isMissingPath } from '../utils/is-missing-path';
import { sweepStale } from '../utils/sweep-stale';

/** Renames of a write retried after its directory was pruned under it (see moveInto). */
const MOVE_ATTEMPTS = 5;

/** A regular file a key names: its path with symlinks resolved, and its stats. */
export interface LocalFile {
  path: string;
  stats: Stats;
}

/**
 * Maps validated keys to paths under a LocalDisk's root, and keeps every access inside it:
 * a path is used only once its real location (symlinks resolved) is under the root's.
 * A symlink swapped in between that check and the access is not caught, so the root must
 * not be writable by anyone you would not let write the files themselves.
 */
export class LocalPaths {
  /** The root, absolute. */
  readonly root: string;
  /** `<root>/.bunavel`: temporary files and metadata. */
  readonly internal: string;
  private realRoot: Promise<string> | undefined;

  constructor(root: string) {
    this.root = resolve(root);
    this.internal = join(this.root, LOCAL_INTERNAL_DIR);
  }

  /**
   * The root's real path, creating the root (and the internal directory) on first use. That
   * first use also removes temporary files older than an hour, left by writes that crashed
   * (a write in progress keeps its file far fresher).
   */
  ready(): Promise<string> {
    if (this.realRoot) return this.realRoot;

    const real = (async () => {
      const tmp = join(this.internal, 'tmp');

      await mkdir(tmp, { recursive: true });
      await sweepStale(tmp, STALE_TMP_MS);

      return realpath(this.root);
    })();

    // A failure (no permission yet) is retried on the next call.
    real.catch(() => {
      if (this.realRoot === real) this.realRoot = undefined;
    });
    this.realRoot = real;

    return real;
  }

  /** The regular file `key` names, or undefined when there is none. Throws if it resolves outside the root. */
  async file(key: string): Promise<LocalFile | undefined> {
    const root = await this.ready();
    let path: string;

    try {
      path = await realpath(join(this.root, key));
    } catch (error) {
      if (isMissingPath(error)) return undefined;

      throw error;
    }

    this.assertInside(root, path, key);
    const stats = await stat(path).catch((error: unknown) => {
      if (isMissingPath(error)) return undefined;

      throw error;
    });

    return stats?.isFile() ? { path, stats } : undefined;
  }

  /**
   * Where a write of `key` renames its file to: in the key's directory, created if missing,
   * with that directory's real path checked first. The nearest existing ancestor is checked
   * before anything is created, so a symlinked directory pointing elsewhere is refused
   * without creating directories there.
   */
  async target(key: string): Promise<string> {
    const root = await this.ready();
    const dir = dirname(join(this.root, key));
    let existing = dir;

    for (;;) {
      try {
        this.assertInside(root, await realpath(existing), key);
        break;
      } catch (error) {
        if (!isMissingPath(error) || existing === this.root) throw error;

        existing = dirname(existing);
      }
    }

    try {
      await mkdir(dir, { recursive: true });
    } catch (error) {
      const code = (error as { code?: unknown }).code;

      if (code === 'EEXIST' || code === 'ENOTDIR')
        throw new Error(
          `LocalDisk: cannot write "${key}": a part of its path is already a key (a file), so it cannot also be a directory`,
          { cause: error },
        );

      if (code === 'ENAMETOOLONG')
        throw new Error(`LocalDisk: cannot write "${key}": a segment is too long for a file name`, {
          cause: error,
        });

      throw error;
    }

    const real = await realpath(dir);

    this.assertInside(root, real, key);

    return join(real, basename(key));
  }

  /** The real path `key` would be at, its directory checked; undefined when the directory does not exist. */
  async existing(key: string): Promise<string | undefined> {
    const root = await this.ready();
    let dir: string;

    try {
      dir = await realpath(dirname(join(this.root, key)));
    } catch (error) {
      if (isMissingPath(error)) return undefined;

      throw error;
    }

    this.assertInside(root, dir, key);

    return join(dir, basename(key));
  }

  /**
   * Renames `tmp` to `key`'s path. A delete() of another key (or in another process) may
   * remove the directory as it prunes empty ones, between its creation and the rename: then
   * the directory is made again, a few times at most. That rename fails with ENOENT, or, on
   * macOS, with EINVAL when the directory was removed after it was resolved (probed on
   * macOS 26 with Bun 1.5; not documented, so both codes are retried).
   */
  async moveInto(key: string, tmp: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await rename(tmp, await this.target(key));
      } catch (error) {
        const code = (error as { code?: unknown }).code;

        if ((code === 'ENOENT' || code === 'EINVAL') && attempt < MOVE_ATTEMPTS) continue;

        if (code === 'EISDIR' || code === 'ENOTEMPTY' || code === 'EEXIST')
          throw new Error(`LocalDisk: cannot write "${key}": it is a directory of other keys`, {
            cause: error,
          });

        if (code === 'ENAMETOOLONG')
          throw new Error(
            `LocalDisk: cannot write "${key}": a segment is too long for a file name`,
            {
              cause: error,
            },
          );

        throw error;
      }
    }
  }

  private assertInside(root: string, path: string, key: string): void {
    if (path !== root && !path.startsWith(root + sep))
      throw new Error(
        `LocalDisk: key "${key}" resolves outside the disk's root (through a symlink)`,
      );
  }
}
