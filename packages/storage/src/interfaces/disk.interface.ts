import type { S3FilePresignOptions, S3ListObjectsResponse, S3Options, S3Stats } from 'bun';
import type { StorageData, StorageListInput } from '../storage.types';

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
