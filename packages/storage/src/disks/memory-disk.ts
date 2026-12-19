import type { S3FilePresignOptions, S3ListObjectsResponse, S3Options, S3Stats } from 'bun';
import type { Disk } from '../interfaces/disk.interface';
import type { StorageData, StorageListInput } from '../storage.types';
import { byUtf8 } from '../utils/by-utf8';
import { listOptions } from '../utils/list-options';
import { normalizeKey } from '../utils/normalize-key';
import { toBytes } from '../utils/to-bytes';
import { typeOfKey } from '../utils/type-of-key';
import { NoSuchKeyError } from './no-such-key.error';

type MemoryObject = { bytes: Uint8Array; type: string; lastModified: Date; etag: string };

/** Continuation tokens are opaque in S3; ours records whether the last entry was a common prefix. */
const PREFIX_TOKEN = 'p:';
const KEY_TOKEN = 'k:';

/**
 * In-process disk for tests: same semantics as S3Disk for the `Disk`
 * operations (missing keys reject with `code: 'NoSuchKey'`, list supports
 * prefix/delimiter/maxKeys/startAfter/continuationToken). It has no
 * `file()`; code that needs the native S3File should take an `S3Disk`.
 */
export class MemoryDisk implements Disk {
  private readonly objects = new Map<string, MemoryObject>();

  constructor(readonly bucket = 'memory') {}

  /** Number of stored objects. */
  get size(): number {
    return this.objects.size;
  }

  /** Remove everything (between tests). */
  clear(): void {
    this.objects.clear();
  }

  private get(key: string): MemoryObject {
    key = normalizeKey(key);
    const obj = this.objects.get(key);

    if (!obj) throw new NoSuchKeyError(key);

    return obj;
  }

  /** Per-call S3 options other than `type` (bucket, acl...) have no effect here. */
  async write(key: string, data: StorageData, options?: S3Options): Promise<number> {
    key = normalizeKey(key);
    const bytes = await toBytes(data);
    const etag = `"${new Bun.CryptoHasher('md5').update(bytes).digest('hex')}"`;
    // An explicit type is normalized as Bun's client does (application/json gains
    // ;charset=utf-8). A Bun.file() handle normalizes it the same way, and reads nothing (a
    // fixed name: a long key would throw); a Blob's type stays as given since Bun 1.5. An
    // empty type is no type, as for Bun's client.
    const type = options?.type ? Bun.file('x', { type: options.type }).type : typeOfKey(key);

    this.objects.set(key, { bytes, type, lastModified: new Date(), etag });

    return bytes.byteLength;
  }
  async text(key: string): Promise<string> {
    return new TextDecoder().decode(this.get(key).bytes);
  }
  async json<T = unknown>(key: string): Promise<T> {
    return JSON.parse(await this.text(key)) as T;
  }
  async bytes(key: string): Promise<Uint8Array> {
    return this.get(key).bytes.slice();
  }
  stream(key: string): ReadableStream<Uint8Array> {
    key = normalizeKey(key); // an invalid key throws here, as S3Disk's does; a missing one errors the stream

    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        try {
          controller.enqueue(this.get(key).bytes.slice());
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
  }
  async exists(key: string): Promise<boolean> {
    return this.objects.has(normalizeKey(key));
  }
  async stat(key: string): Promise<S3Stats> {
    const { bytes, type, lastModified, etag } = this.get(key);

    return { size: bytes.byteLength, type, lastModified, etag };
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(normalizeKey(key));
  }

  async list(input?: StorageListInput): Promise<S3ListObjectsResponse> {
    const {
      prefix = '',
      delimiter,
      startAfter,
      continuationToken,
      maxKeys: requested = 1000,
    } = listOptions(input) ?? {};
    const maxKeys = Number.isFinite(requested)
      ? Math.max(0, Math.min(1000, Math.floor(requested)))
      : 1000;
    // A continuation token after a common prefix ("a/c/") resumes past everything under it;
    // startAfter is a plain key comparison, as in S3.
    let after = startAfter;
    let skipUnder: string | undefined;

    if (continuationToken !== undefined) {
      const isPrefix = continuationToken.startsWith(PREFIX_TOKEN);

      if (!isPrefix && !continuationToken.startsWith(KEY_TOKEN))
        throw new TypeError('MemoryDisk.list(): invalid continuationToken');

      after = continuationToken.slice(PREFIX_TOKEN.length);

      if (isPrefix) skipUnder = after;
    }

    const keys = [...this.objects.keys()]
      .filter(
        (k) =>
          k.startsWith(prefix) &&
          (after === undefined || byUtf8(k, after) > 0) &&
          !(skipUnder && k.startsWith(skipUnder)),
      )
      .sort(byUtf8);
    const contents: NonNullable<S3ListObjectsResponse['contents']> = [];
    const prefixes = new Set<string>();
    let token: string | undefined;
    let isTruncated = false;

    for (const key of keys) {
      const cut = delimiter ? key.indexOf(delimiter, prefix.length) : -1;
      const common = cut === -1 ? undefined : key.slice(0, cut + delimiter!.length);

      if (common !== undefined && prefixes.has(common)) continue;

      if (contents.length + prefixes.size >= maxKeys) {
        // With maxKeys 0 there is no last entry to resume from; report not truncated, so loops end.
        isTruncated = token !== undefined;
        break;
      }

      if (common !== undefined) {
        prefixes.add(common);
        token = PREFIX_TOKEN + common;
      } else {
        const obj = this.objects.get(key)!;

        contents.push({
          key,
          size: obj.bytes.byteLength,
          eTag: obj.etag,
          lastModified: obj.lastModified.toISOString(),
          storageClass: 'STANDARD',
        });
        token = KEY_TOKEN + key;
      }
    }

    // Bun omits `contents` and an empty `prefix` from the response; so do we.
    return {
      name: this.bucket,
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

  /** A fake, unsigned `memory://` URL carrying the expiry and method, for assertions. */
  presign(key: string, options?: S3FilePresignOptions): string {
    key = normalizeKey(key);
    const params = new URLSearchParams({
      'X-Amz-Expires': String(options?.expiresIn ?? 86_400),
      method: options?.method ?? 'GET',
    });

    return `memory://${this.bucket}/${key.split('/').map(encodeURIComponent).join('/')}?${params}`;
  }
}
