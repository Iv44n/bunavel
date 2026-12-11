import type { SessionData } from '../interfaces/module-options.interface';
import type { SessionHandle } from '../session';
import { currentSession } from '../session.service';

/** The session type, as `session(ctx)` returns it. */
export type Session<T extends object = SessionData> = SessionHandle<T>;

/**
 * The current request's session as a class accessor, on a controller or any provider called
 * during a request. Standard decorators can't decorate parameters, so it decorates an
 * `accessor` field, read per request (the instance itself stays a singleton):
 *
 *   @Controller('/cart')
 *   class CartController {
 *     @Session() accessor session!: Session<{ cart: string[] }>;
 *
 *     @Post('/')
 *     async add(ctx: Ctx<'/'>) {
 *       await this.session.set('cart', [...((await this.session.get('cart')) ?? []), 'sku']);
 *     }
 *   }
 */
export function Session() {
  return <This, V>(
    _target: ClassAccessorDecoratorTarget<This, V>,
    context: ClassAccessorDecoratorContext<This, V>,
  ): ClassAccessorDecoratorResult<This, V> => {
    if (context.kind !== 'accessor')
      throw new TypeError('@Session() decorates an accessor field: @Session() accessor session');

    return {
      get: () => currentSession() as V,
      set: () => {
        throw new TypeError(`${String(context.name)} is the request's session; it can't be set`);
      },
    };
  };
}
