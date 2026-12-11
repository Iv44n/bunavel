import { inject } from '@bunavel/core';
import { Logger } from '../logger';

/**
 * The app's Logger on a field, with `context` on its lines (default: the class name):
 *
 *   @InjectLogger() private readonly log!: Logger;          // [UsersService]
 *   @InjectLogger('billing') private readonly log!: Logger;
 *
 * Without LoggerModule, a default logger (stdout, `format: 'auto'`) is used.
 */
export function InjectLogger(context?: string) {
  return function <This, V extends Logger>(
    _value: undefined,
    ctx: ClassFieldDecoratorContext<This, V>,
  ) {
    if (ctx.static)
      throw new TypeError(`@InjectLogger() can't be used on static field ${String(ctx.name)}`);

    return function (this: This): V {
      const root = inject(Logger, { optional: true }) ?? Logger.fallback();
      const name = context ?? (this as { constructor?: { name?: string } }).constructor?.name;

      return (name ? root.child(name) : root) as V;
    };
  };
}
