// A non-native thenable from a guard, filter, resolver or lifecycle hook on WebSocket
// gateways, GraphQL resolvers and microservice handlers: awaited, never taken as a value.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Catch,
  Controller,
  Module,
  UseFilters,
  UseGuards,
  UseInterceptors,
  type Application,
  type CanActivate,
  type Interceptor,
} from 'bunavel';
import {
  Field,
  GraphQLModule,
  InterfaceType,
  ObjectType,
  Query,
  Resolver,
  Subscription,
  type GqlExecutionContext,
} from 'bunavel/graphql';
import { MessagePattern, RpcException, type RpcContext } from 'bunavel/microservices';
import { connectWs } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, type WsContext } from 'bunavel/ws';
import { gql } from './fixtures/graphql';
import { listenLocal } from './fixtures/listen';
import { closeAll, inProcessClient, startInProcess } from './fixtures/microservices-helpers';
import { lazy, type Lazy } from './fixtures/thenable';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();

  await closeAll();
});

/** A guard whose verdict is a thenable of what `read` finds true. */
const verdict = (read: (ctx: never) => unknown): CanActivate<never> => ({
  canActivate: (ctx) => lazy(() => read(ctx) === true) as unknown as boolean,
});

class Boom extends Error {}

@Catch(Boom)
class LazyFilter {
  catch(error: Boom) {
    return lazy(() => ({ recovered: error.message }));
  }
}

@Catch(Boom)
class LazyTextFilter {
  catch(error: Boom) {
    return lazy(() => `recovered ${error.message}`);
  }
}

describe('WebSocket gateways', () => {
  const connected: Lazy<void>[] = [];

  @WebSocketGateway('/t', { origin: '*' })
  class G {
    handleConnection() {
      const hook = lazy(() => undefined);

      connected.push(hook);

      return hook;
    }

    @SubscribeMessage('guarded')
    @UseGuards(verdict((ctx: WsContext) => (ctx.data as { allow?: boolean }).allow))
    guarded() {
      return 'in';
    }

    @SubscribeMessage('boom')
    @UseFilters(LazyFilter)
    boom(): never {
      throw new Boom('kaput');
    }
  }

  const open = async () => {
    @Module({ providers: [G] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);

    return connectWs(new URL('/t', (await listenLocal(app)).url));
  };

  test('a guard resolving to false denies the message; true lets it through', async () => {
    const ws = await open();

    await expect(ws.request('guarded', { allow: false })).rejects.toThrow('Forbidden resource');
    expect(await ws.request('guarded', { allow: true })).toBe('in');
    await ws.close();
  });

  test("a filter's thenable is awaited: its value is the reply", async () => {
    const ws = await open();

    expect(await ws.request('boom')).toEqual({ recovered: 'kaput' });
    await ws.close();
  });

  test('a thenable from handleConnection is run, not dropped', async () => {
    connected.length = 0;
    const ws = await open();

    expect(connected.map((c) => c.calls)).toEqual([1]);
    await ws.close();
  });
});

/** Gives the rest 10 ms, and answers with a thenable rather than next()'s own promise. */
const LazyTimeout: Interceptor<GqlExecutionContext> = {
  intercept: (_ctx, next) => lazy(() => next({ signal: AbortSignal.timeout(10) })),
};

describe('GraphQL resolvers', () => {
  @InterfaceType({ resolveType: () => lazy(() => Dog) as never })
  abstract class Animal {
    @Field(String) name!: string;
  }
  @ObjectType({ implements: () => [Animal] })
  class Dog {
    @Field(String) name!: string;
  }

  @Resolver()
  class R {
    @Query(() => String, { nullable: true })
    @UseGuards(verdict((ctx: GqlExecutionContext) => ctx.headers.get('x-allow') === 'yes'))
    guarded(_ctx: GqlExecutionContext): string {
      return 'in';
    }

    @Query(() => String, { nullable: true })
    @UseFilters(LazyTextFilter)
    failing(): Lazy<string> {
      return lazy(() => {
        throw new Boom('kaput');
      });
    }

    @Query(() => String, { nullable: true })
    @UseInterceptors(LazyTimeout)
    slow(): Lazy<string> {
      return lazy(async () => {
        await Bun.sleep(200);

        return 'late';
      });
    }

    @Query(() => Animal)
    animal() {
      return { name: 'Rex' };
    }

    @Subscription(() => String)
    ticks() {
      return lazy(async function* () {
        yield 'a';
        yield 'b';
      });
    }
  }

  const create = async () => {
    @Module({ imports: [GraphQLModule.forRoot({})], providers: [R] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);

    return app;
  };

  test('a guard resolving to false answers FORBIDDEN; true resolves the field', async () => {
    const app = await create();
    const denied = await gql(app, '{ guarded }');

    expect(denied.body.data).toEqual({ guarded: null });
    expect(denied.body.errors![0]).toMatchObject({ extensions: { code: 'FORBIDDEN' } });
    const allowed = await gql(app, '{ guarded }', undefined, { 'x-allow': 'yes' });

    expect(allowed.body).toEqual({ data: { guarded: 'in' } });
  });

  test("a resolver's rejecting thenable reaches its filter, whose thenable is awaited", async () => {
    const { body } = await gql(await create(), '{ failing }');

    expect(body).toEqual({ data: { failing: 'recovered kaput' } });
  });

  test("an interceptor's thenable that the abort rejects is SERVICE_UNAVAILABLE", async () => {
    const { body } = await gql(await create(), '{ slow }');

    expect(body.data).toEqual({ slow: null });
    expect(body.errors![0].extensions.code).toBe('SERVICE_UNAVAILABLE');
  });

  test('resolveType returning a thenable of a class', async () => {
    const { body } = await gql(await create(), '{ animal { __typename name } }');

    expect(body).toEqual({ data: { animal: { __typename: 'Dog', name: 'Rex' } } });
  });

  test('a subscription returning a thenable of an async iterable streams it', async () => {
    const res = await (
      await create()
    ).handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: 'subscription { ticks }' }),
    });
    const text = await res.text();

    expect(text).toContain('data: {"data":{"ticks":"a"}}');
    expect(text).toContain('data: {"data":{"ticks":"b"}}');
  });
});

describe('microservice handlers', () => {
  @Controller()
  class Handlers {
    @MessagePattern('guarded')
    @UseGuards(verdict((ctx: RpcContext) => (ctx.data as { allow?: boolean }).allow))
    guarded() {
      return 'in';
    }
  }

  @Module({ controllers: [Handlers] })
  class M {}

  test('a guard resolving to false denies with Forbidden resource; true replies', async () => {
    const { bus } = await startInProcess(M);
    const client = inProcessClient(bus);

    expect(await client.send('guarded', { allow: true })).toBe('in');
    const denied = await Promise.resolve(client.send('guarded', { allow: false })).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(denied).toBeInstanceOf(RpcException);
    expect((denied as RpcException).getError()).toEqual({
      status: 'error',
      message: 'Forbidden resource',
    });
  });
});
