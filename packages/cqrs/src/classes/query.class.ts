import type { QUERY_RESULT } from '../cqrs.constants';

/**
 * Base class for a query with a typed result:
 *
 *   class GetUser extends Query<User | undefined> { constructor(readonly id: string) { super(); } }
 *   const user = await queryBus.execute(new GetUser('u1')); // User | undefined
 *
 * The result type is a phantom: nothing is added to instances at runtime.
 */
export abstract class Query<TResult = unknown> {
  declare readonly [QUERY_RESULT]: TResult;
}
