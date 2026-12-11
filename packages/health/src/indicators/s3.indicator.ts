import type {
  HealthCheckContext,
  HealthIndicator,
  IndicatorOptions,
} from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadStorage, type ListableBucket } from '../utils/peers';

export interface S3CheckOptions extends IndicatorOptions {
  /** A StorageModule disk name. Default: the default disk. */
  disk?: string;
  /** Check this `Bun.S3Client` (or any storage Disk) instead of one from StorageModule. */
  client?: ListableBucket;
}

/**
 * The bucket is reachable and the credentials can list it: one `ListObjectsV2` with
 * `maxKeys: 1` (so the key needs `s3:ListBucket`). Down reports S3's error code
 * (`NoSuchBucket`, `SignatureDoesNotMatch`, `ConnectionRefused`...). Bun's S3 client takes no
 * AbortSignal: a request past the timeout stays open until the endpoint answers or drops it,
 * and the single flight in `runCheck` bounds how many are open. Default name: `s3`, or
 * `s3:<disk>`.
 */
export function s3Check(options: S3CheckOptions = {}): HealthIndicator {
  const { disk, client } = options;

  return defineIndicator('s3Check()', disk ? `s3:${disk}` : 's3', options, async (ctx) => {
    const target = client ?? (await storageDisk(ctx, disk));

    // Not raced against the signal (see redisCheck).
    await target.list({ maxKeys: 1 });
  });
}

async function storageDisk(
  ctx: HealthCheckContext,
  disk: string | undefined,
): Promise<ListableBucket> {
  const { Storage } = await loadStorage();

  return required(ctx.resolve(Storage), 'StorageModule').disk(disk);
}
