import { EVENTS_HANDLER } from '../cqrs.constants';
import type { MessageClass } from '../cqrs.types';
import type { IEventHandler } from '../interfaces/handler.interface';
import { addHandledTypes } from './handler-metadata';

/**
 * Makes a provider a handler of one or more event classes: `eventBus.publish(new E())`
 * calls its `handle(event)`. An event may have any number of handlers. List the class in
 * a module's `providers`. Handlers match the event's exact class.
 */
export function EventsHandler<const E extends readonly MessageClass[]>(...events: E) {
  return (
    target: abstract new (...args: never[]) => IEventHandler<InstanceType<E[number]>>,
    ctx: ClassDecoratorContext,
  ): void => {
    addHandledTypes('EventsHandler', 'handle', events, target, ctx, EVENTS_HANDLER);
  };
}
