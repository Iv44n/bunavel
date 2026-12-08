import type { COMMAND_RESULT } from '../cqrs.constants';

/**
 * Base class for a command with a typed result:
 *
 *   class CreateUser extends Command<User> { constructor(readonly email: string) { super(); } }
 *   const user = await commandBus.execute(new CreateUser('a@b.c')); // User
 *
 * The result type is a phantom: nothing is added to instances at runtime.
 */
export abstract class Command<TResult = unknown> {
  declare readonly [COMMAND_RESULT]: TResult;
}
