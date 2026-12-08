import { COMMAND_HANDLER } from '../cqrs.constants';
import type { MessageClass, NotQuery } from '../cqrs.types';
import type { ICommandHandler } from '../interfaces/handler.interface';
import type { ICommand } from '../interfaces/message.interface';
import { addHandledTypes } from './handler-metadata';

/**
 * Makes a provider the handler of a command class: `commandBus.execute(new C())` calls
 * its `execute(command)`. List the class in a module's `providers`. A command has one
 * handler: a second one for the same class fails boot. For a `Command<T>`, `execute`
 * must return `T` (or a promise of it).
 */
export function CommandHandler<C extends ICommand & NotQuery>(command: MessageClass<C>) {
  return (
    target: abstract new (...args: never[]) => ICommandHandler<C>,
    ctx: ClassDecoratorContext,
  ): void => {
    addHandledTypes('CommandHandler', 'execute', [command], target, ctx, COMMAND_HANDLER);
  };
}
