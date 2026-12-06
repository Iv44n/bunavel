import type { BackendFactory, DefaultJobOptions, IQueueBackend } from 'bullmq';
import type { QueueClient } from '../queue.types';
import type { QueueLogger } from './queue-logger.interface';

/** A `QueueModule.forRoot()` config after defaults. */
export interface ResolvedQueueConfig {
  readonly key: string;
  readonly prefix: string;
  readonly defaultJobOptions: DefaultJobOptions | undefined;
  /** Redis connection options, or the custom backend's connection as given. */
  readonly connection: unknown;
  readonly client: QueueClient | undefined;
  readonly backendFactory: BackendFactory<IQueueBackend, unknown> | undefined;
  readonly verifyConnection: boolean;
  readonly healthTimeout: number;
  readonly shutdownTimeout: number;
  readonly manualRegistration: boolean;
  readonly logger: QueueLogger | undefined;
  readonly scheduler: {
    readonly queue: string;
    readonly concurrency: number;
    readonly prune: boolean;
  };
  readonly unknownJobs: { readonly maxWait: number; readonly delay: number };
}
