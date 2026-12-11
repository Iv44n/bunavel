import { refuseNotReady } from './utils/refuse-while-building.util';
import type { Command } from './classes/command.class';
import { BEFORE_DISPATCH } from './cqrs.constants';
import type { Untyped } from './cqrs.types';
import { CommandHandlerNotFoundError } from './errors/handler-not-found.error';
import { HandlerRegistry } from './handler-registry';
import type { ExecuteOptions } from './interfaces/execute-options.interface';

/** Sends a command to its one `@CommandHandler`. */
export class CommandBus {
  /** @internal */
  // Until the explorer exists, providers are still being built: refuse.
  [BEFORE_DISPATCH]: (() => void) | undefined = refuseNotReady;
  /** @internal */
  readonly registry = new HandlerRegistry(
    'command',
    (name) => new CommandHandlerNotFoundError(name),
  );

  /**
   * Runs the command's handler and resolves with what it returns. For a `Command<T>`
   * the result is typed `T`. Rejects with `CommandHandlerNotFoundError` when no provider
   * handles the command's class, and with whatever the handler throws.
   */
  execute<R>(command: Command<R>, options?: ExecuteOptions): Promise<R>;
  /** An untyped command: resolves with `R` (default `unknown`). */
  execute<R = unknown>(command: Untyped, options?: ExecuteOptions): Promise<R>;
  execute(command: object, options?: ExecuteOptions): Promise<unknown> {
    try {
      this[BEFORE_DISPATCH]?.();
    } catch (error) {
      return Promise.reject(error);
    }

    return this.registry.dispatch(command, options);
  }
}
