import type { QueueEventsListener as BullQueueEventsListener, WorkerListener } from 'bullmq';
import type { ProcessorOptions } from './processor-options.interface';
import type { QueueEventsListenerOptions } from './queue-events-listener-options.interface';
import type { ScheduledOptions } from './scheduled-options.interface';

export interface ProcessorDef {
  queue: string;
  options: ProcessorOptions;
}
export interface ProcessDef {
  key: string | symbol;
  /** Metadata object of the class that declared it. */
  owner: object;
  name: string;
}
export interface WorkerEventDef {
  key: string | symbol;
  /** Metadata object of the class that declared it. */
  owner: object;
  event: keyof WorkerListener;
}
export interface EventsListenerDef {
  queue: string;
  options: QueueEventsListenerOptions;
}
export interface QueueEventDef {
  key: string | symbol;
  /** Metadata object of the class that declared it. */
  owner: object;
  event: keyof BullQueueEventsListener;
}

export interface ScheduledDef {
  key: string | symbol;
  /** Metadata object of the class that declared it. */
  owner: object;
  schedule: { pattern: string } | { every: number };
  options: ScheduledOptions;
}
