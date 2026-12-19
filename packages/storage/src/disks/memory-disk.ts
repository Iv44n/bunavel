import type { S3FilePresignOptions, S3ListObjectsResponse, S3Options, S3Stats } from 'bun';
import type { Disk } from '../interfaces/disk.interface';
import { DEFAULT_PRESIGN_EXPIRY } from '../storage.constants';
import type { StorageData, StorageListInput } from '../storage.types';
import { byUtf8 } from '../utils/by-utf8';
import { contentType } from '../utils/content-type';
import { listCursor } from '../utils/list-cursor';
import { listPage } from '../utils/list-page';
import { normalizeKey } from '../utils/normalize-key';
import { toBytes } from '../utils/to-bytes';
import { NoSuchKeyError } from './no-such-key.error';

type MemoryObject = { bytes: Uint8Array; type: string; lastModified: Date; etag: string };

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
    const type = contentType(key, options?.type);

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
    const cursor = listCursor(input, 'MemoryDisk');
    const { prefix, after, skipUnder } = cursor;
    const keys = [...this.objects.keys()]
      .filter(
        (k) =>
          k.startsWith(prefix) &&
          (after === undefined || byUtf8(k, after) > 0) &&
          !(skipUnder && k.startsWith(skipUnder)),
      )
      .sort(byUtf8);

    return listPage(this.bucket, cursor, keys, (key) => {
      const obj = this.objects.get(key)!;

      return {
        key,
        size: obj.bytes.byteLength,
        eTag: obj.etag,
        lastModified: obj.lastModified.toISOString(),
        storageClass: 'STANDARD',
      };
    });
  }

  /** A fake, unsigned `memory://` URL carrying the expiry and method, for assertions. */
  presign(key: string, options?: S3FilePresignOptions): string {
    key = normalizeKey(key);
    const params = new URLSearchParams({
      'X-Amz-Expires': String(options?.expiresIn ?? DEFAULT_PRESIGN_EXPIRY),
      method: options?.method ?? 'GET',
    });

    return `memory://${this.bucket}/${key.split('/').map(encodeURIComponent).join('/')}?${params}`;
  }
}
