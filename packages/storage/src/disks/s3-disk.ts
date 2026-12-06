import type {
  S3Client,
  S3File,
  S3FilePresignOptions,
  S3ListObjectsResponse,
  S3Options,
  S3Stats,
} from 'bun';
import type { Disk } from '../interfaces/disk.interface';
import type { StorageData, StorageListInput } from '../storage.types';
import { listOptions } from '../utils/list-options';
import { normalizeKey } from '../utils/normalize-key';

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
