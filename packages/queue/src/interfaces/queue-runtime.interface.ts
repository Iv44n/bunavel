import type { Queue, Worker } from 'bullmq';
import type { ModuleRef } from '@bunavel/core';
import type { QueueClient } from '../queue.types';
import type { JobSchemas } from './queue-definition.interface';
import type { ResolvedQueueConfig } from './resolved-queue-config.interface';

export interface QueueEntry {
  readonly name: string;
  readonly queue: Queue;
  readonly config: ResolvedQueueConfig;
  readonly prefix: string;
  readonly client: QueueClient | undefined;
  readonly jobs: JobSchemas | undefined;
  readonly close: () => void;
}

export interface Closable {
  close(force?: boolean): Promise<void>;
}

export interface Running<T extends Closable> {
  readonly component: T;
  readonly disconnect: () => void;
}

export interface RunningWorker extends Running<Worker> {
  readonly config: ResolvedQueueConfig;
  /** Handler calls in progress (validation included), so shutdown knows what is active. */
  readonly inflight: Set<Promise<unknown>>;
}

/** How to get the object a job runs on: one long-lived instance, or a new one per job. */
export interface Target {
  readonly cls: Function;
  readonly mod: ModuleRef;
  readonly instance: object | undefined;
}
