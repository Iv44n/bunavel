import type { ResultOf } from '../cqrs.types';
import type { ICommand, IEvent, IQuery } from './message.interface';

/** Handles one command class (or several). Returns the command's result, or a promise of it. */
export interface ICommandHandler<C extends ICommand = ICommand, R = ResultOf<C>> {
  execute(command: C): R | Promise<R>;
}

/** Handles one query class (or several). Returns the query's result, or a promise of it. */
export interface IQueryHandler<Q extends IQuery = IQuery, R = ResultOf<Q>> {
  execute(query: Q): R | Promise<R>;
}

/**
 * Handles one or more event classes. Its result is ignored. Declared as a property so the
 * parameter is checked strictly: `@EventsHandler(A, B)` on `handle(event: A)` is an error.
 */
export interface IEventHandler<E extends IEvent = IEvent> {
  handle: (event: E) => unknown;
}
