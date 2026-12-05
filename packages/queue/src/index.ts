export { QueueModule } from './queue.module';
export type {
  QueueModuleOptions,
  RedisQueueModuleOptions,
  BackendQueueModuleOptions,
  QueueModuleAsyncOptions,
  RegisterFlowProducerOptions,
} from './queue.module';
export { QueueRegistry } from './registry';
export type { QueueLogger, RegisterQueueOptions, ResolvedQueueConfig } from './registry';
export { defineQueue, queueToken, flowProducerToken, JOB_REF } from './definition';
export type {
  QueueDefinition,
  JobSchemas,
  JobName,
  JobInput,
  JobOutput,
  JobOf,
  TypedQueue,
} from './definition';
export {
  Processor,
  Process,
  OnWorkerEvent,
  QueueEventsListener,
  OnQueueEvent,
  Scheduled,
} from './decorators';
export type {
  ProcessorOptions,
  QueueEventsListenerOptions,
  ScheduleSpec,
  ScheduledOptions,
} from './decorators';
export { DEFAULT_CLIENTS } from './connection';
export type { QueueClient, QueueComponent, QueueConnectionOptions } from './connection';
export { QueueStatus, JOB_STATES } from './status';
export type { QueueSummary, FailedJobSummary, JobState } from './status';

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
} from 'bullmq';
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
