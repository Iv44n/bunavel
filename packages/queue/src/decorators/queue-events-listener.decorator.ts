import type { Class } from '@bunavel/core';
import type { EventsListenerDef } from '../interfaces/decorator-metadata.interface';
import type { QueueEventsListenerOptions } from '../interfaces/queue-events-listener-options.interface';
import { EVENTS_LISTENER } from '../queue.constants';
import type { QueueRef } from '../queue.types';
import { checkQueueName } from '../utils/check-queue-name.util';
import { queueNameOf } from '../utils/queue-name-of.util';

/**
 * Listen to a queue's global events, from any process (Nest's `@QueueEventsListener()`).
 * Each listener class gets its own BullMQ `QueueEvents` (one blocking connection). Methods
 * marked `@OnQueueEvent(event)` receive BullMQ's `(args, id)`.
 */
export function QueueEventsListener(queue: QueueRef, options: QueueEventsListenerOptions = {}) {
  const name = queueNameOf(queue);
  checkQueueName(name, '@QueueEventsListener');
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[EVENTS_LISTENER] = { queue: name, options } satisfies EventsListenerDef;
  };
}
