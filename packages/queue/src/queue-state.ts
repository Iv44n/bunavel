import type { FlowProducer, QueueEvents } from 'bullmq';
import type { QueueEntry, Running, RunningWorker } from './interfaces/queue-runtime.interface';
import type { ResolvedQueueConfig } from './interfaces/resolved-queue-config.interface';

/** Everything QueueModule created for one app. Shared by every QueueRegistry instance of it. */
export class QueueState {
  readonly queues = new Map<string, QueueEntry>();
  readonly flows = new Map<string, Running<FlowProducer>>();
  readonly workers = new Map<string, RunningWorker>();
  readonly listeners: Array<Running<QueueEvents>> = [];
  readonly configs = new Map<string, ResolvedQueueConfig>();
  /** Job scheduler ids each config's @Scheduled methods declare, set by register(). */
  readonly scheduled = new Map<string, ReadonlySet<string>>();
  registering: Promise<void> | undefined = undefined;
  draining: Promise<void> | undefined = undefined;
  closing: Promise<void> | undefined = undefined;
}

/** Keyed by the app's container (`moduleRef.container`). */
export const states = new WeakMap<object, QueueState>();
