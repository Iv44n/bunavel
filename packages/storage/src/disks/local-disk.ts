import { rm, rmdir, stat as statPath, unlink, utimes } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { S3FilePresignOptions, S3ListObjectsResponse, S3Options, S3Stats } from 'bun';
import type { Disk } from '../interfaces/disk.interface';
import type { LocalDiskOptions } from '../interfaces/local-disk-options.interface';
import type { StorageData, StorageListInput } from '../storage.types';
import { contentType } from '../utils/content-type';
import { isMissingPath } from '../utils/is-missing-path';
import { listCursor } from '../utils/list-cursor';
import { listPage } from '../utils/list-page';
import { localKey } from '../utils/local-key';
import { md5File } from '../utils/md5-file';
import { typeOfKey } from '../utils/type-of-key';
import { walkKeys } from '../utils/walk-keys';
import { KeyedQueue } from './keyed-queue';
import { serveSigned, type ServedFile } from './local-file-server';
import { LocalMetadata } from './local-metadata';
import { type LocalFile, LocalPaths } from './local-paths';
import { LocalSigner } from './local-signer';
import { NoSuchKeyError } from './no-such-key.error';

/** True for a valid key exactly as written (listings skip any other file name). */
const isKey = (key: string): boolean => {
  try {
    return localKey(key) === key;
  } catch {
    return false;
  }
};

/**
 * A disk on the local file system, under `root`, with S3's semantics for the `Disk`
 * operations: missing keys reject with `code: 'NoSuchKey'`, `delete()` of a missing key
 * succeeds, and `list()` pages in S3's response shape (prefix, delimiter, maxKeys,
 * startAfter, continuationToken) in UTF-8 key order.
 *
 * Writes are atomic: the data goes to a temporary file under `<root>/.bunavel/tmp`, then is
 * renamed into place, so a reader sees the old file or the new one, never part of one. The
 * content type and the MD5 ETag are recorded beside it, for `stat()`.
 *
 * Keys never leave the root: `..`, absolute paths, NUL bytes, backslashes and paths that
 * resolve outside it through a symlink are refused. With `url` and `secret`, `presign()`
 * signs URLs that `StorageModule` serves (or `serve(req)` in your own route).
 *
 * Unlike S3, `a` and `a/b` cannot both be keys (one would be a file and a directory), and on
 * a case-insensitive file system (macOS, Windows by default) `A` and `a` are the same key.
 */
export class LocalDisk implements Disk {
  readonly name: string;
  private readonly paths: LocalPaths;
  private readonly meta: LocalMetadata;
  private readonly tmp: string;
  private readonly signer: LocalSigner | undefined;
  private readonly queue = new KeyedQueue();

  constructor(options: LocalDiskOptions) {
    if (typeof options?.root !== 'string' || options.root === '')
      throw new TypeError('LocalDisk: `root` is required (the directory to store files under)');

    if ((options.url === undefined) !== (options.secret === undefined))
      throw new TypeError('LocalDisk: `url` and `secret` go together (both sign URLs)');

    this.name = options.name ?? 'local';
    this.paths = new LocalPaths(options.root);
    this.tmp = join(this.paths.internal, 'tmp');
    this.meta = new LocalMetadata(this.paths.internal, this.tmp);
    this.signer =
      options.url !== undefined && options.secret !== undefined
        ? new LocalSigner(options.url, options.secret)
        : undefined;
  }

  /** The root directory, absolute. */
  get root(): string {
    return this.paths.root;
  }

  /** The path signed URLs are served under (`url`'s path), or null when this disk does not sign URLs. */
  get servePath(): string | null {
    return this.signer?.path ?? null;
  }

  /** Whether both disks sign URLs, with the same secret (`StorageModule` refuses that at boot). */
  sharesSecretWith(other: LocalDisk): boolean {
    return (
      this.signer !== undefined &&
      other.signer !== undefined &&
      this.signer.sharesSecretWith(other.signer)
    );
  }

  /** The absolute path of `key`'s file (which may not exist). Throws for an invalid key. */
  path(key: string): string {
    return join(this.paths.root, localKey(key));
  }

  /** Writes atomically; `options.type` is recorded for `stat()` (other S3 options have no effect). */
  async write(key: string, data: StorageData, options?: S3Options): Promise<number> {
    key = localKey(key);

    // Queued synchronously, so a write and a delete of one key run in the order they were called.
    return this.queue.run(key, async () => {
      await this.paths.ready();

      return this.writeNow(key, data, options?.type);
    });
  }

  private async writeNow(key: string, data: StorageData, type: string | undefined) {
    const tmp = join(this.tmp, crypto.randomUUID());

    try {
      // Bun.write streams a Request or Response body, and copies a file with the fastest
      // syscall (its docs); a DataView, which it does not take, is viewed as bytes.
      if (data instanceof Request || data instanceof Response) await Bun.write(tmp, data);
      else if (ArrayBuffer.isView(data))
        await Bun.write(tmp, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      else await Bun.write(tmp, data);

      // The write's time is the object's: Bun copies a file input with clonefile() on macOS
      // (its docs), and a clone may keep the source's times.
      const now = new Date();

      await utimes(tmp, now, now);
      const stats = await statPath(tmp);
      const etag = await md5File(tmp);

      await this.paths.moveInto(key, tmp);
      // After the rename, so a failed write leaves no metadata behind. Until it lands, a
      // reader gets what a file changed outside the disk gets: a fresh hash, the key's type.
      await this.meta.write(key, {
        type: contentType(key, type),
        etag,
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        ino: stats.ino,
      });

      return stats.size;
    } catch (error) {
      await rm(tmp, { force: true });

      throw error;
    }
  }

  async text(key: string): Promise<string> {
    return Bun.file((await this.found(key)).path).text();
  }
  async json<T = unknown>(key: string): Promise<T> {
    return Bun.file((await this.found(key)).path).json() as Promise<T>;
  }
  async bytes(key: string): Promise<Uint8Array> {
    return Bun.file((await this.found(key)).path).bytes();
  }
  /** An invalid key throws here; a missing one errors the stream with `code: 'NoSuchKey'`. */
  stream(key: string): ReadableStream<Uint8Array> {
    key = localKey(key);
    let reader:
      | {
          read(): Promise<{ done: boolean; value?: Uint8Array }>;
          cancel(reason?: unknown): Promise<void>;
        }
      | undefined;

    return new ReadableStream<Uint8Array>({
      start: async () => {
        reader = Bun.file((await this.found(key)).path)
          .stream()
          .getReader();
      },
      pull: async (controller) => {
        const { done, value } = await reader!.read();

        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader?.cancel(reason),
    });
  }
  async exists(key: string): Promise<boolean> {
    return (await this.paths.file(localKey(key))) !== undefined;
  }
  async stat(key: string): Promise<S3Stats> {
    const { size, mtimeMs, type, etag } = await this.describe(localKey(key), await this.found(key));

    return { size, lastModified: new Date(mtimeMs), etag, type };
  }
  /** Removes the file and its metadata, then any directories left empty (S3 has none to keep). */
  async delete(key: string): Promise<void> {
    key = localKey(key);

    return this.queue.run(key, () => this.deleteNow(key));
  }

  private async deleteNow(key: string): Promise<void> {
    const path = await this.paths.existing(key);

    if (path === undefined) return;

    try {
      if (!(await statPath(path)).isDirectory()) await unlink(path);
    } catch (error) {
      if (!isMissingPath(error)) throw error;
    }

    await this.meta.delete(key);

    for (let dir = dirname(key); dir !== '.'; dir = dirname(dir)) {
      // Stops at the first directory still holding something (or already gone).
      if (
        !(await rmdir(join(this.paths.root, dir)).then(
          () => true,
          () => false,
        ))
      )
        break;
    }
  }

  async list(input?: StorageListInput): Promise<S3ListObjectsResponse> {
    const cursor = listCursor(input, 'LocalDisk');
    const root = await this.paths.ready();

    return listPage(this.name, cursor, walkKeys(root, cursor, isKey), async (key) => {
      const stats = await statPath(join(root, key)).catch(() => undefined);

      // Deleted since the walk read its directory: listed as S3 lists a key deleted mid-page.
      if (!stats) return { key, storageClass: 'STANDARD' };

      const meta = await this.meta.read(key, stats);

      return {
        key,
        size: stats.size,
        // Only a recorded ETag: hashing every file of a page would read them all.
        ...(meta && { eTag: meta.etag }),
        lastModified: stats.mtime.toISOString(),
        storageClass: 'STANDARD',
      };
    });
  }

  /**
   * A URL `StorageModule` serves (see `url`) until `expiresIn` seconds from now (default 24
   * hours), for GET and HEAD. `type` and `contentDisposition` override the response's
   * headers. Signing is local and synchronous; the key need not exist yet.
   */
  presign(key: string, options?: S3FilePresignOptions): string {
    key = localKey(key);

    if (!this.signer)
      throw new Error(
        'LocalDisk.presign(): this disk does not sign URLs; configure `url` and `secret` (new LocalDisk({ root, url, secret }))',
      );

    return this.signer.sign(key, options);
  }

  /** Answers a request for one of this disk's signed URLs (see `presign()`). */
  serve(req: Request): Promise<Response> {
    if (!this.signer) return Promise.resolve(new Response('Not Found', { status: 404 }));

    return serveSigned(req, this.signer, async (key): Promise<ServedFile | undefined> => {
      const file = await this.paths.file(key);

      return file && { path: file.path, ...(await this.describe(key, file)) };
    });
  }

  private async found(key: string): Promise<LocalFile> {
    const file = await this.paths.file(localKey(key));

    if (!file) throw new NoSuchKeyError(localKey(key));

    return file;
  }

  /** What `stat()` reports: the recorded type and ETag, or, for a file changed outside the disk, the key's type and a fresh hash. */
  private async describe(key: string, file: LocalFile) {
    const meta = await this.meta.read(key, file.stats);

    return {
      size: file.stats.size,
      mtimeMs: file.stats.mtimeMs,
      type: meta?.type ?? typeOfKey(key),
      etag: meta?.etag ?? (await md5File(file.path)),
    };
  }
}
