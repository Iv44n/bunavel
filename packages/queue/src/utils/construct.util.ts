import type { BackendFactory } from 'bullmq';
import type { ResolvedQueueConfig } from '../interfaces/resolved-queue-config.interface';

/** Constructs a BullMQ component with the config's backend factory, if it has one. */
export function construct<T>(
  config: ResolvedQueueConfig,
  plain: () => T,
  custom: (factory: BackendFactory) => unknown,
): T {
  // The custom backend's classes differ only in their backend type parameter.
  return config.backendFactory ? (custom(config.backendFactory as BackendFactory) as T) : plain();
}
