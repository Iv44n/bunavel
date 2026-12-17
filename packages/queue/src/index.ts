export { QueueModule } from './queue.module';
export type {
  QueueModuleOptions,
  RedisQueueModuleOptions,
  BackendQueueModuleOptions,
  QueueModuleAsyncOptions,
  RegisterFlowProducerOptions,
} from './interfaces';
export { QueueRegistry } from './queue.registry';
export type { QueueLogger, RegisterQueueOptions, ResolvedQueueConfig } from './interfaces';
export { defineQueue } from './define-queue';
export { queueToken, flowProducerToken } from './utils';
export { JOB_REF } from './queue.constants';
export type {
  QueueDefinition,
  JobSchemas,
  JobName,
  JobInput,
  JobOutput,
  JobOf,
  TypedQueue,
} from './interfaces';
export {
  Processor,
  Process,
  OnWorkerEvent,
  QueueEventsListener,
  OnQueueEvent,
  Scheduled,
} from './decorators';
export type { ProcessorOptions, QueueEventsListenerOptions, ScheduledOptions } from './interfaces';
export type { ScheduleSpec } from './queue.types';
export { DEFAULT_CLIENTS } from './connection';
export type { QueueClient, QueueComponent, QueueConnectionOptions } from './queue.types';
export { QueueStatus } from './queue-status';
export { JOB_STATES } from './queue.constants';
export type { QueueSummary, FailedJobSummary } from './interfaces';
export type { JobState } from './queue.types';

// BullMQ itself, so apps need no separate import (and get the same copy).
export {
  Queue,
  Worker,
  QueueEvents,
  FlowProducer,
  Job,
  UnrecoverableError,
  DelayedError,
  WaitingChildrenError,
  RateLimitError,
} from './utils/peers';
export type {
  JobsOptions,
  BulkJobOptions,
  DefaultJobOptions,
  WorkerOptions,
  QueueOptions,
  QueueEventsOptions,
  FlowJob,
  FlowProducerOptions,
  RepeatOptions,
  SandboxedJob,
  WorkerListener,
  QueueEventsListener as QueueEventsListenerEvents,
} from 'bullmq';
