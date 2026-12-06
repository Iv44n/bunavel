import type { Queue } from 'bullmq';
import type { ModuleRef } from '@bunavel/core';
import type { QueueState } from '../queue-state';
import type { QueueClient, QueueComponent } from '../queue.types';
import type { QueueLogger } from './queue-logger.interface';
import type { RegisterQueueOptions } from './register-queue-options.interface';
import type { ResolvedQueueConfig } from './resolved-queue-config.interface';

/**
 * @internal The part of a QueueRegistry its helpers (explorer, worker runner, scheduler,
 * shutdown) use: the app's shared state and the registry's own private methods.
 */
export interface QueueHost {
  readonly moduleRef: ModuleRef;
  readonly state: QueueState;
  configs(): ResolvedQueueConfig[];
  config(key: string | undefined, where: string): ResolvedQueueConfig;
  logger(config?: ResolvedQueueConfig): QueueLogger;
  connect(
    config: ResolvedQueueConfig,
    component: QueueComponent,
    client?: QueueClient,
  ): { connection: unknown; close: () => void };
  createQueue(options: RegisterQueueOptions, config: ResolvedQueueConfig): Promise<Queue>;
  dropQueue(name: string): Promise<void>;
  safely(config: ResolvedQueueConfig, where: string, fn: () => unknown): void;
}
