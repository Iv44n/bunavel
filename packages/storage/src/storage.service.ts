import type { S3File, S3FilePresignOptions, S3ListObjectsResponse, S3Options, S3Stats } from 'bun';
import { S3Disk } from './disks/s3-disk';
import type { Disk } from './interfaces/disk.interface';
import type { StorageOptions } from './interfaces/storage-options.interface';
import type { StorageData, StorageListInput } from './storage.types';
import { defined } from './utils/defined';
import { toDisk } from './utils/to-disk';

/**
 * The storage service. Its own methods act on the default disk; `disk(name)`
 * returns another one. Inject with `inject(Storage)`.
 *
 * With no options at all the default disk is `Bun.s3`, which reads Bun's
 * env vars (S3_ACCESS_KEY_ID / AWS_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
 * S3_BUCKET, S3_REGION, S3_ENDPOINT, and the AWS_* equivalents).
 */
export class Storage implements Disk {
  private readonly disks: ReadonlyMap<string, Disk>;
  private readonly defaultDisk: Disk;
  private readonly defaultName: string;

  constructor(options: Omit<StorageOptions, 'global'> = {}) {
    const { disks, default: defaultName, ...rest } = options;
    const shared = defined(rest);
    const entries: [string, Disk][] = disks
      ? Object.entries(disks).map(([name, config]) => [name, toDisk(config, shared)])
      : [['default', Object.keys(shared).length === 0 ? new S3Disk(Bun.s3) : toDisk(shared, {})]];

    if (entries.length === 0) throw new Error('StorageModule: `disks` is empty');

    this.disks = new Map(entries);

    const name =
      defaultName ?? (this.disks.has('default') || entries.length > 1 ? 'default' : entries[0]![0]);
    const disk = this.disks.get(name);

    if (!disk) {
      throw new Error(
        defaultName !== undefined
          ? `StorageModule: default disk "${defaultName}" is not one of: ${[...this.disks.keys()].join(', ')}`
          : `StorageModule: several disks and none named "default"; set \`default\` to one of: ${[...this.disks.keys()].join(', ')}`,
      );
    }

    this.defaultDisk = disk;
    this.defaultName = name;
  }

  /** A named disk. With no name, the default disk. */
  disk(name?: string): Disk {
    if (name === undefined) return this.defaultDisk;

    const disk = this.disks.get(name);

    if (!disk)
      throw new Error(
        `Storage: unknown disk "${name}" (configured: ${[...this.disks.keys()].join(', ')})`,
      );

    return disk;
  }

  /** Names of the configured disks. */
  get diskNames(): string[] {
    return [...this.disks.keys()];
  }

  /**
   * The native S3File for `key` on the default disk (or `disk`). Throws if
   * that disk is not S3-backed (e.g. a MemoryDisk in tests).
   */
  file(key: string, options?: S3Options & { disk?: string }): S3File {
    const { disk: name, ...s3Options } = options ?? {};
    const disk = this.disk(name);

    if (!(disk instanceof S3Disk)) {
      throw new TypeError(
        `Storage.file(): disk "${name ?? this.defaultName}" is not an S3Disk; use stream()/bytes()/text() for portable reads`,
      );
    }

    return disk.file(key, s3Options);
  }

  write(key: string, data: StorageData, options?: S3Options): Promise<number> {
    return this.defaultDisk.write(key, data, options);
  }
  text(key: string): Promise<string> {
    return this.defaultDisk.text(key);
  }
  json<T = unknown>(key: string): Promise<T> {
    return this.defaultDisk.json<T>(key);
  }
  bytes(key: string): Promise<Uint8Array> {
    return this.defaultDisk.bytes(key);
  }
  stream(key: string): ReadableStream<Uint8Array> {
    return this.defaultDisk.stream(key);
  }
  exists(key: string): Promise<boolean> {
    return this.defaultDisk.exists(key);
  }
  stat(key: string): Promise<S3Stats> {
    return this.defaultDisk.stat(key);
  }
  delete(key: string): Promise<void> {
    return this.defaultDisk.delete(key);
  }
  list(input?: StorageListInput): Promise<S3ListObjectsResponse> {
    return this.defaultDisk.list(input);
  }
  presign(key: string, options?: S3FilePresignOptions): string {
    return this.defaultDisk.presign(key, options);
  }
}
