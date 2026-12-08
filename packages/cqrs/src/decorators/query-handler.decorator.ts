import { QUERY_HANDLER } from '../cqrs.constants';
import type { MessageClass, NotCommand } from '../cqrs.types';
import type { IQueryHandler } from '../interfaces/handler.interface';
import type { IQuery } from '../interfaces/message.interface';
import { addHandledTypes } from './handler-metadata';

/**
 * Makes a provider the handler of a query class: `queryBus.execute(new Q())` calls its
 * `execute(query)`. List the class in a module's `providers`. A query has one handler:
 * a second one for the same class fails boot. For a `Query<T>`, `execute` must return
 * `T` (or a promise of it).
 */
export function QueryHandler<Q extends IQuery & NotCommand>(query: MessageClass<Q>) {
  return (
    target: abstract new (...args: never[]) => IQueryHandler<Q>,
    ctx: ClassDecoratorContext,
  ): void => {
    addHandledTypes('QueryHandler', 'execute', [query], target, ctx, QUERY_HANDLER);
  };
}
