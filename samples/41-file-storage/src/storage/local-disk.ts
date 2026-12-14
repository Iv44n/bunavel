import type { S3FilePresignOptions, S3ListObjectsResponse, S3Options, S3Stats } from 'bun';
import type { Stats } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import {
  normalizeKey,
  NoSuchKeyError,
  type Disk,
  type StorageData,
  type StorageListInput,
} from 'bunavel/storage';

/** Continuation tokens record whether the last entry was a key or a common prefix. */
const KEY_TOKEN = 'k:';
const PREFIX_TOKEN = 'p:';
/** Files being written: `<key>.<uuid>.tmp`, renamed into place when complete. */
const TEMP_FILE = /\.[0-9a-f-]{36}\.tmp$/;

const byUtf8 = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** The file's stats, or undefined when it doesn't exist (any more). */
async function statOrUndefined(path: string): Promise<Stats | undefined> {
  try {
    return await stat(path);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;

    throw error;
  }
}

/**
 * A disk on the local file system: each key is a file under `root`. It implements the same
 * `Disk` operations as the S3 disk, so `Storage` treats both alike. Files are read and written
 * with `Bun.file()` and `Bun.write()`.
 */
export class LocalDisk implements Disk {
  constructor(readonly root: string) {}

  /**
   * The file for a key. `normalizeKey()` addresses keys as the S3 disk does (backslashes become
   * `/`, leading and trailing slashes are dropped) and refuses empty keys, URLs and `.` or `..`
   * segments, so a key can't leave `root`. Empty segments are refused here too: on S3 `a//b` and
   * `a/b` are different objects, but on a file system they are the same file.
   */
  private path(key: string): string {
    const normalized = normalizeKey(key);

    if (normalized.includes('//'))
      throw new TypeError(`LocalDisk: invalid key "${key}" (empty segments are not allowed)`);

    return join(this.root, normalized);
  }

  /** A file that exists, or a NoSuchKey rejection. */
  private async existing(key: string) {
    const file = Bun.file(this.path(key));

    if (!(await file.exists())) throw new NoSuchKeyError(key);

    return file;
  }

  /**
   * Writes to a temporary file and renames it into place, so readers never see half a file.
   * The content type comes from the key's extension, as on S3 without an explicit `type`.
   */
  async write(key: string, data: StorageData, _options?: S3Options): Promise<number> {
    const path = this.path(key);
    const temp = `${path}.${crypto.randomUUID()}.tmp`;

    await mkdir(dirname(path), { recursive: true });

    // Bun.write takes strings, buffers, Blobs and Responses; a Request is read as a Response.
    const body = data instanceof Request ? new Response(data.body) : data;

    try {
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

  /** Reads a chunk only when the consumer asks for one; cancelling closes the file. */
  stream(key: string): ReadableStream<Uint8Array> {
    const file = Bun.file(this.path(key));
    let chunks: AsyncIterator<Uint8Array> | undefined;

    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        // A missing file errors the stream, as a missing S3 object does.
        if (!chunks && !(await file.exists())) return controller.error(new NoSuchKeyError(key));

        chunks ??= file.stream()[Symbol.asyncIterator]();
        const { done, value } = await chunks.next();

        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: async (reason) => {
        await chunks?.return?.(reason);
      },
    });
  }

  exists(key: string): Promise<boolean> {
    return Bun.file(this.path(key)).exists();
  }

  /** The etag is derived from size and modification time, so stat() doesn't read the file. */
  async stat(key: string): Promise<S3Stats> {
    const path = this.path(key);
    const info = await statOrUndefined(path);

    if (!info?.isFile()) throw new NoSuchKeyError(key);

    const etag = `"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;

    return { size: info.size, lastModified: info.mtime, etag, type: Bun.file(path).type };
  }

  async delete(key: string): Promise<void> {
    // Deleting a missing key succeeds, as on S3.
    await rm(this.path(key), { force: true });
  }

  /**
   * One page of keys in UTF-8 order, as S3's ListObjectsV2: `prefix`, `delimiter` (keys below
   * it are grouped into `commonPrefixes`), `startAfter`, `maxKeys` (at most 1000) and
   * `continuationToken`, which resumes where `nextContinuationToken` left off.
   */
  async list(input?: StorageListInput): Promise<S3ListObjectsResponse> {
    const options = typeof input === 'string' ? { prefix: input } : (input ?? {});
    const { prefix = '', delimiter, startAfter, continuationToken } = options;
    const requested = options.maxKeys ?? 1000;
    const maxKeys = Number.isFinite(requested)
      ? Math.max(0, Math.min(1000, Math.floor(requested)))
      : 1000;
    let after = startAfter;
    let skipUnder: string | undefined;

    if (continuationToken !== undefined) {
      const isPrefix = continuationToken.startsWith(PREFIX_TOKEN);

      if (!isPrefix && !continuationToken.startsWith(KEY_TOKEN))
        throw new TypeError('LocalDisk.list(): invalid continuationToken');

      after = continuationToken.slice(KEY_TOKEN.length);

      // After a common prefix, resume past everything under it.
      if (isPrefix) skipUnder = after;
    }

    const entries = await readdir(this.root, { recursive: true, withFileTypes: true }).catch(
      () => [],
    );
    const keys = entries
      .filter((entry) => entry.isFile() && !TEMP_FILE.test(entry.name))
      .map((entry) => relative(this.root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
      .filter(
        (key) =>
          key.startsWith(prefix) &&
          (after === undefined || byUtf8(key, after) > 0) &&
          !(skipUnder && key.startsWith(skipUnder)),
      )
      .sort(byUtf8);
    const page: string[] = [];
    const prefixes = new Set<string>();
    let token: string | undefined;
    let isTruncated = false;

    for (const key of keys) {
      const cut = delimiter ? key.indexOf(delimiter, prefix.length) : -1;
      const common = cut === -1 ? undefined : key.slice(0, cut + delimiter!.length);

      if (common !== undefined && prefixes.has(common)) continue;

      if (page.length + prefixes.size >= maxKeys) {
        isTruncated = token !== undefined;
        break;
      }

      if (common !== undefined) {
        prefixes.add(common);
        token = PREFIX_TOKEN + common;
      } else {
        page.push(key);
        token = KEY_TOKEN + key;
      }
    }

    const contents = [];

    for (const key of page) {
      // A file deleted since readdir() is left out.
      const info = await statOrUndefined(join(this.root, key));

      if (info) contents.push({ key, size: info.size, lastModified: info.mtime.toISOString() });
    }

    return {
      name: this.root,
      ...(prefix !== '' && { prefix }),
      ...(delimiter && { delimiter }),
      maxKeys,
      keyCount: contents.length + prefixes.size,
      isTruncated,
      ...(isTruncated && { nextContinuationToken: token }),
      ...(contents.length > 0 && { contents }),
      ...(prefixes.size > 0 && { commonPrefixes: [...prefixes].map((p) => ({ prefix: p })) }),
    };
  }

  /** Nothing can sign a URL for a local file; serve it through a route instead. */
  presign(key: string, _options?: S3FilePresignOptions): string {
    throw new TypeError(`LocalDisk: cannot presign "${key}", files are served by the app`);
  }
}
