import type {
  S3Client,
  S3File,
  S3FilePresignOptions,
  S3ListObjectsOptions,
  S3ListObjectsResponse,
  S3Options,
  S3Stats,
} from 'bun';

/** Anything `S3Client.write()` accepts: strings, buffers, Blobs, files, Requests, Responses... */
export type StorageData = Parameters<S3Client['write']>[1];

/** `list()` takes Bun's list options, or a bare prefix string. */
export type StorageListInput = S3ListObjectsOptions | string;

/**
 * The operations every disk supports. `S3Disk` adds `file()` (the native
 * S3File) and `client`; `MemoryDisk` is the in-process test double.
 *
 * Missing keys behave like S3: `text()`, `json()`, `bytes()` and `stat()`
 * reject with an error whose `code` is `'NoSuchKey'`; `delete()` of a
 * missing key succeeds.
 */
export interface Disk {
  /** Upload `data` to `key`; resolves to the number of bytes written. */
  write(key: string, data: StorageData, options?: S3Options): Promise<number>;
  text(key: string): Promise<string>;
  json<T = unknown>(key: string): Promise<T>;
  bytes(key: string): Promise<Uint8Array>;
  /** Stream the object's body. `new Response(disk.stream(key))` proxies it. */
  stream(key: string): ReadableStream<Uint8Array>;
  exists(key: string): Promise<boolean>;
  stat(key: string): Promise<S3Stats>;
  delete(key: string): Promise<void>;
  /** One page (up to 1000 keys) of `ListObjectsV2`; follow `nextContinuationToken` for more. */
  list(input?: StorageListInput): Promise<S3ListObjectsResponse>;
  /** A signed URL; synchronous, no network call. Default expiry is Bun's (24h). */
  presign(key: string, options?: S3FilePresignOptions): string;
}

/**
 * Validates a key and returns it the way Bun's S3 client will address it
 * (backslashes become `/`, leading and trailing slashes are dropped; Bun
 * stores `dir/` as `dir`). Empty keys, `.`/`..`
 * segments and URL-like keys (`s3://`, `https://`, any `scheme://`) are
 * rejected: Bun would otherwise send `../x` outside the bucket path, or parse
 * `x://other/k` as a different bucket and key.
 */
export function normalizeKey(key: string): string {
  if (typeof key !== 'string') throw new TypeError('Storage: key must be a string');
  const normalized = key.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (normalized === '') throw new TypeError('Storage: key must not be empty');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(normalized))
    throw new TypeError(`Storage: invalid key "${key}" (pass a key, not a URL)`);
  if (normalized.split('/').some((part) => part === '.' || part === '..')) {
    throw new TypeError(`Storage: invalid key "${key}" ("." and ".." segments are not allowed)`);
  }
  return normalized;
}

/** Prefixes and startAfter get the same leading-slash and backslash handling as keys (a trailing `/` is kept). */
const normalizePrefix = (value: string): string => value.replace(/\\/g, '/').replace(/^\/+/, '');

function listOptions(input: StorageListInput | undefined): S3ListObjectsOptions | undefined {
  const options = typeof input === 'string' ? { prefix: input } : input;
  if (!options) return undefined;
  return {
    ...options,
    ...(options.prefix !== undefined && { prefix: normalizePrefix(options.prefix) }),
    ...(options.startAfter !== undefined && { startAfter: normalizePrefix(options.startAfter) }),
  };
}

/** A disk backed by Bun's native `S3Client`. */
export class S3Disk implements Disk {
  constructor(readonly client: S3Client) {}

  /**
   * The native, lazy S3File: no request is made until you read, write or
   * stat it. Returning it from a handler (`new Response(file)`) answers with
   * a 302 to a presigned URL; use `stream()` to proxy the bytes instead.
   */
  file(key: string, options?: S3Options): S3File {
    return this.client.file(normalizeKey(key), options);
  }

  async write(key: string, data: StorageData, options?: S3Options): Promise<number> {
    return this.client.write(normalizeKey(key), data, options);
  }
  async text(key: string): Promise<string> {
    return this.client.file(normalizeKey(key)).text();
  }
  async json<T = unknown>(key: string): Promise<T> {
    return this.client.file(normalizeKey(key)).json() as Promise<T>;
  }
  async bytes(key: string): Promise<Uint8Array> {
    return this.client.file(normalizeKey(key)).bytes();
  }
  stream(key: string): ReadableStream<Uint8Array> {
    return this.client.file(normalizeKey(key)).stream();
  }
  async exists(key: string): Promise<boolean> {
    return this.client.exists(normalizeKey(key));
  }
  async stat(key: string): Promise<S3Stats> {
    return this.client.stat(normalizeKey(key));
  }
  async delete(key: string): Promise<void> {
    await this.client.delete(normalizeKey(key));
  }
  async list(input?: StorageListInput): Promise<S3ListObjectsResponse> {
    return this.client.list(listOptions(input));
  }
  presign(key: string, options?: S3FilePresignOptions): string {
    return this.client.presign(normalizeKey(key), options);
  }
}

class NoSuchKeyError extends Error {
  readonly code = 'NoSuchKey';
  constructor(readonly path: string) {
    super('The specified key does not exist.');
    this.name = 'S3Error';
  }
}

type MemoryObject = { bytes: Uint8Array; type: string; lastModified: Date; etag: string };

async function toBytes(data: StorageData): Promise<Uint8Array> {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer || data instanceof SharedArrayBuffer)
    return new Uint8Array(data.slice(0));
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  return data.bytes();
}

/**
 * The Content-Type Bun's client sends without an explicit `type`: it comes
 * from the key's extension, not from the data (a Blob's or Response's own
 * type is ignored), and is application/octet-stream when there is none.
 */
const typeOfKey = (key: string): string => Bun.file(key.slice(key.lastIndexOf('/') + 1)).type;

const utf8 = new TextEncoder();
/** S3 orders keys by UTF-8 bytes, not UTF-16 code units. */
const byUtf8 = (a: string, b: string): number => Buffer.compare(utf8.encode(a), utf8.encode(b));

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
    // An explicit type is normalized as Bun's client does (e.g. application/json gains ;charset=utf-8).
    const type =
      options?.type !== undefined ? new Blob([], { type: options.type }).type : typeOfKey(key);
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
