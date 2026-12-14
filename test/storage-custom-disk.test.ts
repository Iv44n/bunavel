// What bunavel/storage exports for writing a Disk of your own: the missing-key error, a check
// that recognises it from every disk, and the key normalisation S3Disk and MemoryDisk use.
import { describe, expect, test } from 'bun:test';
import { S3Client, type S3ListObjectsResponse, type S3Stats } from 'bun';
import {
  isNoSuchKey,
  MemoryDisk,
  normalizeKey,
  NoSuchKeyError,
  Storage,
  type Disk,
  type StorageData,
} from 'bunavel/storage';

/** A minimal custom disk over a Map: keys and missing keys go through the exported helpers. */
class MapDisk implements Disk {
  readonly files = new Map<string, string>();

  private read(key: string): string {
    const text = this.files.get(normalizeKey(key));

    if (text === undefined) throw new NoSuchKeyError(key);

    return text;
  }

  async write(key: string, data: StorageData): Promise<number> {
    const text = String(data);

    this.files.set(normalizeKey(key), text);

    return text.length;
  }

  async text(key: string): Promise<string> {
    return this.read(key);
  }

  async json<T = unknown>(key: string): Promise<T> {
    return JSON.parse(this.read(key)) as T;
  }

  async bytes(key: string): Promise<Uint8Array> {
    return new TextEncoder().encode(this.read(key));
  }

  stream(key: string): ReadableStream<Uint8Array> {
    return new Blob([this.read(key)]).stream();
  }

  async exists(key: string): Promise<boolean> {
    return this.files.has(normalizeKey(key));
  }

  async stat(key: string): Promise<S3Stats> {
    const text = this.read(key);

    return { size: text.length, lastModified: new Date(0), etag: '""', type: 'text/plain' };
  }

  async delete(key: string): Promise<void> {
    this.files.delete(normalizeKey(key));
  }

  async list(): Promise<S3ListObjectsResponse> {
    return { contents: [...this.files.keys()].map((key) => ({ key })) };
  }

  presign(key: string): string {
    throw new TypeError(`MapDisk: cannot presign "${key}"`);
  }
}

describe('custom disks', () => {
  test('NoSuchKeyError is recognised by isNoSuchKey(), like MemoryDisk rejections', async () => {
    const error = await new MemoryDisk().text('nope.txt').catch((e: unknown) => e);

    expect(isNoSuchKey(error)).toBe(true);
    expect(isNoSuchKey(new NoSuchKeyError('nope.txt'))).toBe(true);
    expect(new NoSuchKeyError('nope.txt')).toMatchObject({ code: 'NoSuchKey', path: 'nope.txt' });
    expect(isNoSuchKey(new Error('other'))).toBe(false);
    expect(isNoSuchKey(undefined)).toBe(false);
    expect(isNoSuchKey('NoSuchKey')).toBe(false);
  });

  test('normalizeKey() addresses keys as S3 does and refuses keys that leave the bucket', () => {
    expect(normalizeKey('\\cats\\tom.png/')).toBe('cats/tom.png');
    expect(() => normalizeKey('a/../../etc/passwd')).toThrow(/"\." and "\.\." segments/);
    expect(() => normalizeKey('s3://other/key')).toThrow(/not a URL/);
    expect(() => normalizeKey('/')).toThrow(/must not be empty/);
  });

  test('Storage over a custom disk: same keys, same missing-key check', async () => {
    const disk = new MapDisk();
    const storage = new Storage({ disks: { default: disk } });

    await storage.write('/cats/tom.txt', 'Tom');
    expect(await storage.text('cats/tom.txt')).toBe('Tom');
    expect([...disk.files.keys()]).toEqual(['cats/tom.txt']);
    expect(isNoSuchKey(await storage.text('cats/nope.txt').catch((e: unknown) => e))).toBe(true);
  });

  test.skipIf(!process.env.TEST_S3_ENDPOINT)(
    'a missing S3 object passes isNoSuchKey()',
    async () => {
      const client = new S3Client({
        endpoint: process.env.TEST_S3_ENDPOINT,
        bucket: process.env.TEST_S3_BUCKET ?? 'bunavel-test',
        accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY,
        region: process.env.TEST_S3_REGION ?? 'us-east-1',
      });
      const error = await client
        .file(`storage-custom-disk/${crypto.randomUUID()}`)
        .text()
        .catch((e: unknown) => e);

      expect(isNoSuchKey(error)).toBe(true);
    },
  );
});
