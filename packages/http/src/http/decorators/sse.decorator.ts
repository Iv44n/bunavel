import { ownList } from '@bunavel/core/internal';
import { ROUTES } from '../http.constants';
import type { Ctx, RouteCtxCheck } from '../interfaces/ctx.interface';
import type { RouteSchemas } from '../interfaces/route-schemas.interface';
import { checkSseOptions } from '../sse/sse';
import type { SseOptions, SseSource } from '../sse/sse.interface';
import type { RouteDef } from './route.decorators';

/**
 * A GET route streaming Server-Sent Events. The handler returns an async generator (or any
 * iterable, or a promise of one); each value becomes an event: strings and JSON as `data:`,
 * objects with a `data` key as full messages (`event`, `id`, `retry`). Guards, interceptors
 * and middleware run as on any route, before the stream starts.
 *
 *   @Sse('/ticks', { keepAlive: 15_000 })
 *   async *ticks(ctx: Ctx<'/ticks'>) {
 *     for (let i = 0; !ctx.signal.aborted; i++) { yield { data: { i }, event: 'tick' }; await Bun.sleep(1000); }
 *   }
 */
export function Sse<const P extends string = '', const S extends RouteSchemas & SseOptions = {}>(
  path?: P,
  options?: S,
) {
  return <This, C>(
    _value: (this: This, ctx: C) => SseSource | Response | Promise<SseSource | Response>,
    ctx: ClassMethodDecoratorContext<
      This,
      (this: This, ctx: C) => SseSource | Response | Promise<SseSource | Response>
    >,
  ): RouteCtxCheck<C, Ctx<P, SchemasOf<S>>, SchemasOf<S>> => {
    const { keepAlive, retry, ...schemas } = options ?? {};

    checkSseOptions({ keepAlive, retry });
    ownList<RouteDef>(ctx.metadata, ROUTES).push({
      method: 'GET',
      path: path ?? '',
      key: ctx.name,
      schemas,
      sse: { keepAlive, retry },
    });

    return undefined as RouteCtxCheck<C, Ctx<P, SchemasOf<S>>, SchemasOf<S>>;
  };
}

/** The route-schema part of @Sse() options (the SSE settings don't affect `ctx`). */
type SchemasOf<S> = Omit<S, keyof SseOptions>;
