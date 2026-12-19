import type { S3Client, S3Options } from 'bun';
import type { Disk } from './disk.interface';

/**
 * A disk is configured with S3 options, an existing S3Client, or any `Disk` (e.g.
 * `new LocalDisk({ root })` or `new MemoryDisk()`). A plain object always means S3 options.
 */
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
