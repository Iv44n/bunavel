import { ownList, readMeta } from '@bunavel/core/internal';
import { SAGAS } from '../cqrs.constants';
import type { SagaFn } from '../cqrs.types';
import type { SagaDef } from '../interfaces/handler-def.interface';

/**
 * Marks a method (or a function-valued property) of a singleton provider as a saga. It is
 * called once at boot with the stream of every published event, and returns commands to
 * dispatch: an async iterable (an `EventStream` chain or an async generator), an
 * iterable, or a subscribable such as an RxJS Observable.
 *
 *   @Saga()
 *   orderPaid = (events: EventStream) =>
 *     events.ofType(OrderPaid).map((e) => new ShipOrder(e.orderId));
 */
export function Saga() {
  return <This, V extends SagaFn>(
    _value: V | undefined,
    ctx: ClassMethodDecoratorContext<This, V> | ClassFieldDecoratorContext<This, V>,
  ): void => {
    // Discovery reads instance members by name, so these would be silently skipped.
    if (ctx.static || ctx.private)
      throw new TypeError(
        `@Saga can't be used on ${ctx.static ? 'static' : 'private'} member ${String(ctx.name)}: ` +
          'sagas are public instance methods or properties',
      );

    const defs = ownList<SagaDef>(ctx.metadata, SAGAS);

    if (!defs.some((d) => d.key === ctx.name)) defs.push({ key: ctx.name });
  };
}

/** The `@Saga()` members of a class (inherited ones included). */
export function getSagas(target: Function): readonly SagaDef[] {
  return readMeta<SagaDef[]>(target, SAGAS) ?? [];
}
