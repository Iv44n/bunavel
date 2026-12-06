import { statfs } from 'node:fs/promises';
import { HealthCheckError } from '../errors/health-check.error';
import type { ByteSize, HealthData } from '../health.types';
import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator } from '../utils/define-indicator';
import { formatBytes, parseBytes } from '../utils/sizes';

export interface DiskCheckOptions extends IndicatorOptions {
  /** A path on the filesystem to check. Default `'/'`. */
  path?: string;
  /** Down when more than this fraction is used: `0.9` = 90% (Terminus's `thresholdPercent`). */
  thresholdPercent?: number;
  /** Down when less than this is free to unprivileged users (bytes, or `'5gb'`). */
  minFree?: ByteSize;
}

/**
 * Free space on the filesystem holding `path`, from `statfs` (node:fs, which Bun implements).
 * Free is what unprivileged users can write (`bavail`), so reserved blocks count as used.
 * Default name: `disk`.
 */
export function diskCheck(options: DiskCheckOptions = {}): HealthIndicator {
  const { path = '/', thresholdPercent } = options;
  if (
    thresholdPercent !== undefined &&
    !(typeof thresholdPercent === 'number' && thresholdPercent > 0 && thresholdPercent <= 1)
  )
    throw new Error(
      `diskCheck(): thresholdPercent is a fraction from 0 to 1 (0.9 = 90%), got ${String(thresholdPercent)}`,
    );
  const minFree =
    options.minFree === undefined ? undefined : parseBytes('diskCheck()', options.minFree);
  if (thresholdPercent === undefined && minFree === undefined)
    throw new Error('diskCheck(): set `thresholdPercent`, `minFree`, or both');
  return defineIndicator('diskCheck()', 'disk', options, async () => {
    const stats = await statfs(path);
    const total = stats.blocks * stats.bsize;
    const free = stats.bavail * stats.bsize;
    const usedPercent = total === 0 ? 0 : +((total - free) / total).toFixed(4);
    const data: HealthData = { free, total, usedPercent };
    if (thresholdPercent !== undefined && usedPercent > thresholdPercent)
      throw new HealthCheckError(
        `${(usedPercent * 100).toFixed(1)}% used, over ${(thresholdPercent * 100).toFixed(1)}%`,
        data,
      );
    if (minFree !== undefined && free < minFree)
      throw new HealthCheckError(`${formatBytes(free)} free, under ${formatBytes(minFree)}`, data);
    return data;
  });
}
