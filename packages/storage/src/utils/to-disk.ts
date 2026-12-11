import { S3Client, type S3Options } from 'bun';
import { S3Disk } from '../disks/s3-disk';
import type { Disk } from '../interfaces/disk.interface';
import type { StorageDiskConfig } from '../interfaces/storage-options.interface';
import { defined } from './defined';
import { isDisk } from './is-disk';

export function toDisk(config: StorageDiskConfig, shared: S3Options): Disk {
  if (config instanceof S3Client) return new S3Disk(config);

  if (isDisk(config)) return config;

  return new S3Disk(new S3Client({ ...shared, ...defined(config) }));
}
