// What a handler, guard, interceptor, filter, CORS origin check or onRequestDestroy hook
// returns may be a thenable that isn't a native Promise (a query builder, a PromiseLike
// reply): it is awaited, never serialized or read as a truthy value.
import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Catch,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  RequestScope,
  Scope,
  UseFilters,
  UseGuards,
  UseInterceptors,
  inject,
  type CanActivate,
  type Context,
  type Interceptor,
  type InterceptorNext,
  type OnRequestDestroy,
} from 'bunavel';
import { APP, app as corsApp } from './fixtures/cors';
import { lazy } from './fixtures/thenable';

class Boom extends Error {}

@Catch(Boom)
class BoomFilter {
  catch(error: Boom, ctx: Context) {
    ctx.status(409);

    return lazy(() => ({ filtered: error.message }));
  }
}

class LazyGuard implements CanActivate {
  canActivate(ctx: Context) {
    const allow = ctx.headers.get('x-allow') === 'yes';

    return lazy(() => allow) as unknown as boolean;
  }
}

class LazyInterceptor implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return lazy(async () => ({ wrapped: await next() }));
  }
}

@Controller('/q')
class Queries {
  @Get('/ok')
  ok() {
    return lazy(() => ({ cats: ['tom'] }));
  }

  @Get('/empty')
  empty() {
    return lazy(() => null);
  }

  @Get('/missing')
  missing() {
    return lazy(() => {
      throw new NotFoundException('gone');
    });
  }

  @Get('/filtered')
  @UseFilters(BoomFilter)
  filtered() {
    return lazy(() => {
      throw new Boom('kaput');
    });
  }

  @Get('/guarded')
  @UseGuards(LazyGuard)
  guarded() {
    return 'in';
  }

  @Get('/intercepted')
  @UseInterceptors(LazyInterceptor)
  intercepted() {
    return lazy(() => 'value');
  }
}

const create = async () => {
  @Module({ controllers: [Queries] })
  class M {}
  const a = await Bunavel.create(M);

  a.onUnhandledError = () => {};

  return a;
};

describe('a thenable from a sync handler', () => {
  test('resolving: its value is the JSON body, not its own fields', async () => {
    const res = await (await create()).handle('/q/ok');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cats: ['tom'] });
  });

  test('resolving to null: 204, as a plain null would', async () => {
    expect((await (await create()).handle('/q/empty')).status).toBe(204);
  });

  test('rejecting: the error goes through filters', async () => {
    const a = await create();
    const missing = await a.handle('/q/missing');

    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ statusCode: 404, message: 'gone' });
    const filtered = await a.handle('/q/filtered');

    // The filter's own thenable is awaited too.
    expect(filtered.status).toBe(409);
    expect(await filtered.json()).toEqual({ filtered: 'kaput' });
  });

  test('an interceptor returning a thenable is awaited, and so is the handler under it', async () => {
    const res = await (await create()).handle('/q/intercepted');

    expect(await res.json()).toEqual({ wrapped: 'value' });
  });
});

describe('a guard returning a thenable', () => {
  test('resolving to false denies with 403 (it does not fail open)', async () => {
    const res = await (await create()).handle('/q/guarded');

    expect(res.status).toBe(403);
  });

  test('resolving to true lets the request through', async () => {
    const res = await (await create()).handle('/q/guarded', { headers: { 'x-allow': 'yes' } });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('in');
  });
});

describe('a CORS origin function returning a thenable', () => {
  test('its verdict is awaited: true echoes the origin, false sends none', async () => {
    const yes = await corsApp({ origin: (o) => lazy(() => o === APP) as unknown as boolean });
    const allowed = await yes.handle('/api/items', { headers: { origin: APP } });

    expect(allowed.headers.get('access-control-allow-origin')).toBe(APP);
    const denied = await yes.handle('/api/items', { headers: { origin: 'https://evil.com' } });

    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('an onRequestDestroy hook returning a thenable', () => {
  test('it is awaited before the hooks of providers built earlier run', async () => {
    const order: string[] = [];

    @Injectable({ scope: Scope.REQUEST })
    class First implements OnRequestDestroy {
      onRequestDestroy() {
        order.push('first');
      }
    }

    @Injectable({ scope: Scope.REQUEST })
    class Second implements OnRequestDestroy {
      readonly first = inject(First);
      onRequestDestroy() {
        return lazy(async () => {
          order.push('second:start');
          await Bun.sleep(5);
          order.push('second:done');
        }) as unknown as Promise<void>;
      }
    }

    @Module({ providers: [First, Second] })
    class M {}
    const a = await Bunavel.create(M);
    const scope = new RequestScope({ headers: new Headers() });

    a.resolve(Second, scope);
    await scope.end();
    expect(order).toEqual(['second:start', 'second:done', 'first']);
  });
});
