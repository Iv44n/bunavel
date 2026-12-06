import type { WorkerListener } from 'bullmq';
import type { WorkerEventDef } from '../interfaces/decorator-metadata.interface';
import { WORKER_EVENTS } from '../queue.constants';
import { addDef } from '../utils/add-def.util';

/**
 * Listen to this processor's BullMQ Worker events (Nest's `@OnWorkerEvent()`): `'completed'`,
 * `'failed'`, `'progress'`, `'active'`, `'stalled'`, `'error'`... The method's parameters are
 * checked against BullMQ's `WorkerListener`. Needs a singleton processor.
 */
export function OnWorkerEvent<E extends keyof WorkerListener>(event: E) {
  return <This>(
    _value: (this: This, ...args: Parameters<WorkerListener[E]>) => unknown,
    ctx: ClassMethodDecoratorContext<This>,
  ) => {
    addDef<WorkerEventDef>('@OnWorkerEvent', ctx, WORKER_EVENTS, {
      key: ctx.name,
      owner: ctx.metadata,
      event,
    });
  };
}
