import { requirePeer } from '@bunavel/core/internal';
import type * as BullMQ from 'bullmq';

/*
 * bullmq and ioredis, loaded as this package loads, so an app without them fails at startup
 * naming the fix. Each class is exported as a value and a type with bullmq's own parameters.
 */

const feature = 'bunavel/queue';

export const {
  Queue,
  Worker,
  QueueEvents,
  FlowProducer,
  Job,
  UnrecoverableError,
  DelayedError,
  WaitingChildrenError,
  RateLimitError,
  createBunRedisClient,
} = requirePeer(
  { feature, specifier: 'bullmq', install: ['bullmq', 'ioredis'] },
  () => require('./bullmq') as typeof import('./bullmq'),
);

export const { Redis: IORedis } = requirePeer(
  { feature, specifier: 'ioredis' },
  () => require('./ioredis') as typeof import('./ioredis'),
);

export type IORedis = InstanceType<typeof IORedis>;
// Queue's defaults spell out bullmq's ExtractDataType, ExtractResultType and ExtractNameType,
// which its index doesn't export.
export type Queue<
  DataTypeOrJob = any,
  DefaultResultType = any,
  DefaultNameType extends string = string,
  DataType = DataTypeOrJob extends BullMQ.Job<infer D, any, any> ? D : DataTypeOrJob,
  ResultType = DataTypeOrJob extends BullMQ.Job<any, infer R, any> ? R : DefaultResultType,
  NameType extends string = DataTypeOrJob extends BullMQ.Job<any, any, infer N>
    ? N
    : DefaultNameType,
  B extends BullMQ.IQueueBackend = BullMQ.RedisQueueBackend,
  ConnectionOptionsType = BullMQ.ConnectionOptions,
> = BullMQ.Queue<
  DataTypeOrJob,
  DefaultResultType,
  DefaultNameType,
  DataType,
  ResultType,
  NameType,
  B,
  ConnectionOptionsType
>;
export type Worker<
  DataType = any,
  ResultType = any,
  NameType extends string = string,
  B extends BullMQ.IQueueBackend = BullMQ.RedisQueueBackend,
  ProgressType extends BullMQ.JobProgress = BullMQ.JobProgress,
  ConnectionOptionsType = BullMQ.ConnectionOptions,
> = BullMQ.Worker<DataType, ResultType, NameType, B, ProgressType, ConnectionOptionsType>;
export type QueueEvents<
  ReturnType = any,
  B extends BullMQ.IQueueBackend = BullMQ.RedisQueueBackend,
  ConnectionOptionsType = BullMQ.ConnectionOptions,
> = BullMQ.QueueEvents<ReturnType, B, ConnectionOptionsType>;
export type FlowProducer<
  B extends BullMQ.IQueueBackend = BullMQ.RedisQueueBackend,
  ConnectionOptionsType = BullMQ.ConnectionOptions,
> = BullMQ.FlowProducer<B, ConnectionOptionsType>;
export type Job<
  DataType = any,
  ReturnType = any,
  NameType extends string = string,
  ProgressType extends BullMQ.JobProgress = BullMQ.JobProgress,
> = BullMQ.Job<DataType, ReturnType, NameType, ProgressType>;
export type UnrecoverableError = BullMQ.UnrecoverableError;
export type DelayedError = BullMQ.DelayedError;
export type WaitingChildrenError = BullMQ.WaitingChildrenError;
export type RateLimitError = BullMQ.RateLimitError;
