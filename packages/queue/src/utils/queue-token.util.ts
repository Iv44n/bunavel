import type { Queue } from 'bullmq';
import { InjectionToken } from '@bunavel/core';
import type { JobSchemas, QueueDefinition } from '../interfaces/queue-definition.interface';
import type { TypedQueue } from '../interfaces/typed-queue.interface';
import type { QueueRef } from '../queue.types';
import { queueNameOf } from './queue-name-of.util';

const queueTokens = new Map<string, InjectionToken<unknown>>();

/**
 * Injection token of a registered queue (Nest's `getQueueToken()`):
 * `inject(queueToken('audio'))` gives the BullMQ `Queue`; with a definition,
 * `inject(queueToken(AudioQueue))` gives it as a `TypedQueue`.
 */
export function queueToken<J extends JobSchemas>(
  queue: QueueDefinition<string, J>,
): InjectionToken<TypedQueue<J>>;
export function queueToken(queue: string): InjectionToken<Queue>;
export function queueToken(queue: QueueRef): InjectionToken<unknown> {
  const name = queueNameOf(queue);
  let token = queueTokens.get(name);
  if (!token) queueTokens.set(name, (token = new InjectionToken(`Queue(${name})`)));
  return token;
}
