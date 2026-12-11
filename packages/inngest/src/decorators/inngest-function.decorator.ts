import { ownList } from '@bunavel/core/internal';
import type { InngestContext } from '../inngest-context.types';
import { FUNCTIONS } from '../inngest.constants';
import type { InngestTriggers } from '../inngest.types';
import type { InngestFunctionConfig } from '../interfaces/inngest-function-config.interface';
import type { InngestFunctionDef } from '../interfaces/inngest-function-def.interface';

/**
 * Serve a provider method as an Inngest function. Discovered at bootstrap; `this` is the
 * provider instance, so injected services work as anywhere else. The method gets the
 * SDK's handler context (`{ event, step, ... }`): type it with `InngestContext<triggers>`.
 *
 * ```ts
 * @InngestFunction({ id: 'process-order', triggers: [orderPlaced], retries: 3 })
 * async process({ event, step }: InngestContext<[typeof orderPlaced]>) {
 *   await step.run('charge', () => this.payments.charge(event.data.orderId));
 * }
 * ```
 */
export function InngestFunction<const T extends InngestTriggers = undefined>(
  config: InngestFunctionConfig<T>,
) {
  if (typeof config?.id !== 'string' || config.id === '')
    throw new TypeError('@InngestFunction: `id` must be a non-empty string');

  return <This>(
    _value: (this: This, ctx: InngestContext<T>) => unknown,
    ctx: ClassMethodDecoratorContext<This, (this: This, ctx: InngestContext<T>) => unknown>,
  ) => {
    if (ctx.static || ctx.private)
      throw new TypeError(
        `@InngestFunction('${config.id}') must decorate a public instance method, not ${String(ctx.name)}`,
      );

    const defs = ownList<InngestFunctionDef>(ctx.metadata, FUNCTIONS);

    // Re-decorating an overridden method replaces what it inherited for that method;
    // decorators stacked on the same class's method all stay.
    for (let i = defs.length - 1; i >= 0; i--) {
      const d = defs[i]!;

      if (d.key === ctx.name && d.owner !== ctx.metadata) defs.splice(i, 1);
    }

    defs.push({ key: ctx.name, config: config as InngestFunctionConfig, owner: ctx.metadata });
  };
}
