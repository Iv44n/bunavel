import type { QueueEventsListener as BullQueueEventsListener } from 'bullmq';
import type { QueueEventDef } from '../interfaces/decorator-metadata.interface';
import { QUEUE_EVENTS } from '../queue.constants';
import { addDef } from '../utils/add-def.util';

/** A QueueEvents event (`'completed'`, `'failed'`, `'progress'`...) in a `@QueueEventsListener`. */
export function OnQueueEvent<E extends keyof BullQueueEventsListener>(event: E) {
  return <This>(
    _value: (this: This, ...args: Parameters<BullQueueEventsListener[E]>) => unknown,
    ctx: ClassMethodDecoratorContext<This>,
  ) => {
    addDef<QueueEventDef>('@OnQueueEvent', ctx, QUEUE_EVENTS, {
      key: ctx.name,
      owner: ctx.metadata,
      event,
    });
  };
}
