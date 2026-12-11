import { refuseNotReady } from './utils/refuse-while-building.util';
import type { Query } from './classes/query.class';
import { BEFORE_DISPATCH } from './cqrs.constants';
import type { Untyped } from './cqrs.types';
import { QueryHandlerNotFoundError } from './errors/handler-not-found.error';
import { HandlerRegistry } from './handler-registry';
import type { ExecuteOptions } from './interfaces/execute-options.interface';

/** Sends a query to its one `@QueryHandler`. */
export class QueryBus {
  /** @internal */
  // Until the explorer exists, providers are still being built: refuse.
  [BEFORE_DISPATCH]: (() => void) | undefined = refuseNotReady;
  /** @internal */
  readonly registry = new HandlerRegistry('query', (name) => new QueryHandlerNotFoundError(name));

  /**
   * Runs the query's handler and resolves with what it returns. For a `Query<T>` the
   * result is typed `T`. Rejects with `QueryHandlerNotFoundError` when no provider
   * handles the query's class, and with whatever the handler throws.
   */
  execute<R>(query: Query<R>, options?: ExecuteOptions): Promise<R>;
  /** An untyped query: resolves with `R` (default `unknown`). */
  execute<R = unknown>(query: Untyped, options?: ExecuteOptions): Promise<R>;
  execute(query: object, options?: ExecuteOptions): Promise<unknown> {
    try {
      this[BEFORE_DISPATCH]?.();
    } catch (error) {
      return Promise.reject(error);
    }

    return this.registry.dispatch(query, options);
  }
}
