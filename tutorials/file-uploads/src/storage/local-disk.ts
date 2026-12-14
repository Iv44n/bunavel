import type { S3ListObjectsResponse, S3Stats } from 'bun';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { Disk, StorageData, StorageListInput } from 'bunavel/storage';

/** Rejected like a missing S3 object, so callers check `code === 'NoSuchKey'` on both disks. */
class NoSuchKeyError extends Error {
  readonly code = 'NoSuchKey';

  constructor(key: string) {
    super(`The specified key does not exist: ${key}`);
  }
}

/**
 * A disk on this machine: each key is a file under `root`, read and written with `Bun.file()` and
 * `Bun.write()`. `Storage` uses it exactly like an S3 bucket.
 */
export class LocalDisk implements Disk {
  constructor(readonly root: string) {}

  /** The file for a key. Empty, `.` and `..` segments are refused, so a key can't leave `root`. */
  private path(key: string): string {
    const parts = key.replace(/^\/+|\/+$/g, '').split('/');

    if (parts.some((part) => part === '' || part === '.' || part === '..' || part.includes('\\')))
      throw new TypeError(`LocalDisk: invalid key "${key}"`);

    return join(this.root, ...parts);
  }

  private async existing(key: string) {
    const file = Bun.file(this.path(key));

    if (!(await file.exists())) throw new NoSuchKeyError(key);

    return file;
  }

  /** Writes to a temporary file, then renames it into place: readers never see half a file. */
  async write(key: string, data: StorageData): Promise<number> {
    const path = this.path(key);
    const temp = `${path}.${crypto.randomUUID()}.tmp`;

    await mkdir(dirname(path), { recursive: true });

    try {
      const body = data instanceof Request ? new Response(data.body) : data;
      const bytes = await Bun.write(temp, body as Parameters<typeof Bun.write>[1]);

      await rename(temp, path);

      return bytes;
    } catch (error) {
      await rm(temp, { force: true });

      throw error;
    }
  }

  async text(key: string): Promise<string> {
    return (await this.existing(key)).text();
  }

  async json<T = unknown>(key: string): Promise<T> {
    return (await this.existing(key)).json() as Promise<T>;
  }

  async bytes(key: string): Promise<Uint8Array> {
    return (await this.existing(key)).bytes();
  }

  stream(key: string): ReadableStream<Uint8Array> {
    return Bun.file(this.path(key)).stream();
  }

  exists(key: string): Promise<boolean> {
    return Bun.file(this.path(key)).exists();
  }

  async stat(key: string): Promise<S3Stats> {
    const file = await this.existing(key);
    const info = await stat(this.path(key));

    return { size: info.size, lastModified: info.mtime, etag: '', type: file.type };
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  /** The keys under a prefix, in one page. Enough for this app, which lists from its database. */
  async list(input?: StorageListInput): Promise<S3ListObjectsResponse> {
    const prefix = (typeof input === 'string' ? input : input?.prefix) ?? '';
    const entries = await readdir(this.root, { recursive: true, withFileTypes: true }).catch(
      () => [],
    );
    const keys = entries
      .filter((entry) => entry.isFile() && !entry.name.endsWith('.tmp'))
      .map((entry) => relative(this.root, join(entry.parentPath, entry.name)))
      .filter((key) => key.startsWith(prefix))
      .sort();

    return {
      name: this.root,
      keyCount: keys.length,
      isTruncated: false,
      contents: keys.map((key) => ({ key })),
    };
  }

  /** Nothing can sign a URL for a local file: the app serves its own download links. */
  presign(key: string): string {
    throw new TypeError(`LocalDisk: cannot presign "${key}"`);
  }
}
