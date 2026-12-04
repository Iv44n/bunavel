import {
  S3Client,
  type S3File,
  type S3FilePresignOptions,
  type S3ListObjectsResponse,
  type S3Options,
  type S3Stats,
} from 'bun';
import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import { S3Disk, type Disk, type StorageData, type StorageListInput } from './disk';

/** A disk is configured with S3 options, an existing S3Client, or any `Disk` (e.g. `new MemoryDisk()`). */
export type StorageDiskConfig = S3Options | S3Client | Disk;

export type StorageOptions = S3Options & {
  /**
   * Named disks, Laravel-filesystem style. S3 options given at the top level
   * (credentials, endpoint, region...) are shared defaults for every disk
   * configured with S3 options (including sessionToken, acl and
   * virtualHostedStyle, so set those per disk when disks use different
   * providers). Undefined values are ignored. Without `disks` there is one disk, `default`,
   * built from the top-level options.
   */
  disks?: Record<string, StorageDiskConfig>;
  /** Name of the disk `Storage`'s own methods use. Required when there are several disks and none is named `default`. */
  default?: string;
  /** Default true: `Storage` is injectable everywhere without importing the module. */
  global?: boolean;
};

export interface StorageAsyncOptions {
  /** Modules whose exports the factory needs (Nest's forRootAsync convention). */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (
    ...deps: never[]
  ) => Omit<StorageOptions, 'global'> | Promise<Omit<StorageOptions, 'global'>>;
  /** Default true. */
  global?: boolean;
}

function isDisk(value: StorageDiskConfig): value is Disk {
  const v = value as Partial<Disk>;
  return (
    typeof v.write === 'function' && typeof v.list === 'function' && typeof v.presign === 'function'
  );
}

/** Drops undefined values, so `endpoint: process.env.UNSET` keeps the shared endpoint instead of wiping it. */
function defined(options: S3Options): S3Options {
  return Object.fromEntries(
    Object.entries(options).filter(([, v]) => v !== undefined),
  ) as S3Options;
}

function toDisk(config: StorageDiskConfig, shared: S3Options): Disk {
  if (config instanceof S3Client) return new S3Disk(config);
  if (isDisk(config)) return config;
  return new S3Disk(new S3Client({ ...shared, ...defined(config) }));
}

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

@Module({})
export class StorageModule {
  static forRoot(options: StorageOptions = {}): DynamicModule {
    const { global = true, ...storageOptions } = options;
    return {
      module: StorageModule,
      global,
      providers: [{ provide: Storage, useFactory: () => new Storage(storageOptions) }],
      exports: [Storage],
    };
  }

  static forRootAsync(options: StorageAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => StorageOptions | Promise<StorageOptions>;
    return {
      module: StorageModule,
      global: options.global ?? true,
      imports: options.imports,
      providers: [
        {
          provide: Storage,
          inject: options.inject,
          useFactory: async (...deps: unknown[]) => {
            const { global: _global, ...storageOptions } = await factory(...deps);
            return new Storage(storageOptions);
          },
        },
      ],
      exports: [Storage],
    };
  }
}
