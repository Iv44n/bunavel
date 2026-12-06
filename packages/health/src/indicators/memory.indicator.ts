import { HealthCheckError } from '../errors/health-check.error';
import type { ByteSize, HealthData } from '../health.types';
import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator } from '../utils/define-indicator';
import { formatBytes, parseBytes } from '../utils/sizes';

export interface MemoryCheckOptions extends IndicatorOptions {
  /** Down when `process.memoryUsage().heapUsed` is above this (bytes, or `'150mb'`). */
  heapUsed?: ByteSize;
  /** Down when the resident set size is above this (bytes, or `'1gb'`). */
  rss?: ByteSize;
}

/**
 * Heap used and RSS against thresholds (Terminus's `checkHeap` / `checkRSS` in one). On Bun,
 * `heapUsed` is JavaScriptCore's heap. Default name: `memory`.
 */
export function memoryCheck(options: MemoryCheckOptions): HealthIndicator {
  const heapLimit =
    options?.heapUsed === undefined ? undefined : parseBytes('memoryCheck()', options.heapUsed);
  const rssLimit =
    options?.rss === undefined ? undefined : parseBytes('memoryCheck()', options.rss);
  if (heapLimit === undefined && rssLimit === undefined)
    throw new Error('memoryCheck(): set `heapUsed`, `rss`, or both');
  return defineIndicator('memoryCheck()', 'memory', options, () => {
    const usage = process.memoryUsage();
    const data: HealthData = { heapUsed: usage.heapUsed, rss: usage.rss };
    if (heapLimit !== undefined && usage.heapUsed > heapLimit)
      throw new HealthCheckError(
        `heapUsed ${formatBytes(usage.heapUsed)} is over ${formatBytes(heapLimit)}`,
        data,
      );
    if (rssLimit !== undefined && usage.rss > rssLimit)
      throw new HealthCheckError(
        `rss ${formatBytes(usage.rss)} is over ${formatBytes(rssLimit)}`,
        data,
      );
    return data;
  });
}
