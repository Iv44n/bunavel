import type {
  EventsListenerDef,
  ProcessDef,
  ProcessorDef,
  QueueEventDef,
  ScheduledDef,
  WorkerEventDef,
} from './interfaces/decorator-metadata.interface';
import {
  EVENTS_LISTENER,
  PROCESS,
  PROCESSOR,
  QUEUE_EVENTS,
  SCHEDULED,
  WORKER_EVENTS,
} from './queue.constants';

function own<T>(target: Function, key: symbol): T | undefined {
  const meta = target[Symbol.metadata];

  // Class-level marks are not inherited: a subclass of a processor is not a second processor.
  return meta && Object.hasOwn(meta, key) ? (meta[key] as T) : undefined;
}

function list<T>(target: Function, key: symbol): T[] {
  const meta = target[Symbol.metadata];

  return (meta?.[key] as T[] | undefined) ?? [];
}

export const getProcessor = (t: Function) => own<ProcessorDef>(t, PROCESSOR);
export const getProcessMethods = (t: Function) => list<ProcessDef>(t, PROCESS);
export const getWorkerEvents = (t: Function) => list<WorkerEventDef>(t, WORKER_EVENTS);
export const getEventsListener = (t: Function) => own<EventsListenerDef>(t, EVENTS_LISTENER);
export const getQueueEvents = (t: Function) => list<QueueEventDef>(t, QUEUE_EVENTS);
export const getScheduled = (t: Function) => list<ScheduledDef>(t, SCHEDULED);
