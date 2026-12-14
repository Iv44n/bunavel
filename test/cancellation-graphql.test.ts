// Cooperative cancellation on resolvers: next({ signal }), the call's signal, checkpoints.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  callSignal,
  Injectable,
  inject,
  Module,
  UseInterceptors,
  type Application,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import {
  Args,
  GqlExecutionContext,
  GraphQLModule,
  Int,
  Query,
  Resolver,
  Subscription,
} from 'bunavel/graphql';
import { ResilienceModule, Timeout } from 'bunavel/resilience';
import { gql } from './fixtures/graphql';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

class Deadline implements Interceptor<GqlExecutionContext> {
  intercept(_ctx: GqlExecutionContext, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(20) });
  }
}

class AlreadyAborted implements Interceptor<GqlExecutionContext> {
  intercept(_ctx: GqlExecutionContext, next: InterceptorNext) {
    return next({ signal: AbortSignal.abort() });
  }
}

@Injectable()
class Store {
  readonly written: string[] = [];
  @Timeout('5s')
  async write(value: string, ms = 0) {
    if (ms) await Bun.sleep(ms);

    this.written.push(value);
  }
}

const seen: { signal?: AbortSignal; service?: AbortSignal } = {};

@Resolver()
class Writes {
  private readonly store = inject(Store);

  @Query(() => String)
  @UseInterceptors(Deadline)
  async twoWrites(ctx: GqlExecutionContext) {
    seen.signal = ctx.signal;
    await this.store.write('a', 40);
    await this.store.write('b');

    return 'done';
  }

  // Parameter decorators: the method isn't handed its context, yet it is the resolver.
  @Query(() => String)
  @Args('name', () => String)
  @Timeout(20)
  async slow(name: string) {
    seen.service = callSignal();
    await Bun.sleep(60);

    return name;
  }

  @Query(() => String)
  @UseInterceptors(AlreadyAborted)
  aborted() {
    return 'never';
  }

  @Query(() => String)
  @UseInterceptors(Deadline)
  async quick(ctx: GqlExecutionContext) {
    seen.service = callSignal();
    seen.signal = ctx.signal;

    return 'quick';
  }
}

// Holds a subscription's source after the method returned it, until `release` is called.
const held = { closed: false, entered: false, release: () => {} };

class AfterNext implements Interceptor<GqlExecutionContext> {
  async intercept(_ctx: GqlExecutionContext, next: InterceptorNext) {
    const source = await next();

    held.entered = true;
    await new Promise<void>((resolve) => (held.release = resolve));

    return source;
  }
}

@Resolver()
class Ticks {
  @Subscription(() => Int)
  @UseInterceptors(AfterNext)
  ticks(): AsyncIterable<number> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<number>>(() => {}),
        return: async () => {
          held.closed = true;

          return { done: true, value: undefined };
        },
      }),
    };
  }
}

@Resolver()
class Pings {
  @Subscription(() => Int)
  async *pings(): AsyncGenerator<number> {
    yield 1;
    await new Promise(() => {});
  }

  // The second event's resolve is still running when the client leaves.
  @Subscription(() => Int, {
    resolve: async (n: number) => {
      if (n > 1) await Bun.sleep(100);

      return n;
    },
  })
  async *slowPings(): AsyncGenerator<number> {
    yield 1;
    yield 2;
    await new Promise(() => {});
  }
}

async function create() {
  @Module({
    imports: [GraphQLModule.forRoot(), ResilienceModule.forRoot({ logger: false })],
    providers: [Writes, Ticks, Pings, Store],
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);

  return { app, errors };
}

describe('resolvers', () => {
  test('a timeout interceptor fails the field at once; the next write never happens', async () => {
    const { app, errors } = await create();
    const started = performance.now();
    const { body } = await gql(app, '{ twoWrites }');

    expect(performance.now() - started).toBeLessThan(150);
    expect(body.data).toBeNull();
    expect(body.errors).toHaveLength(1);
    expect(body.errors![0].extensions.code).toBe('SERVICE_UNAVAILABLE');
    expect(seen.signal!.aborted).toBe(true);
    await Bun.sleep(60);
    expect(app.get(Store).written).toEqual(['a']);
    expect(errors).toEqual([]);
  });

  test('each resolver call has its own signal, reached by services through callSignal()', async () => {
    const { app } = await create();
    const { body } = await gql(app, '{ quick }');

    expect(body.data).toEqual({ quick: 'quick' });
    expect(seen.service).toBe(seen.signal);
    expect(seen.signal!.aborted).toBe(false);
  });

  test('a @Timeout on a resolver with parameter decorators aborts its call', async () => {
    const { app, errors } = await create();
    const { body } = await gql(app, '{ slow(name: "x") }');

    expect(body.data).toBeNull();
    expect(seen.service!.aborted).toBe(true);
    await Bun.sleep(60);
    expect(errors).toEqual([]);
  });

  test('an already-aborted next() signal is a SERVICE_UNAVAILABLE error, not a logged bug', async () => {
    const { app, errors } = await create();
    const { body } = await gql(app, '{ aborted }');

    expect(body.errors![0].extensions.code).toBe('SERVICE_UNAVAILABLE');
    expect(errors).toEqual([]);
  });

  test('a client that leaves aborts the resolver signal', async () => {
    const { app } = await create();
    const client = new AbortController();
    const pending = app
      .handle('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ twoWrites }' }),
        signal: client.signal,
      })
      .catch(() => undefined);

    app.get(Store).written.length = 0;
    await Bun.sleep(5);
    client.abort();
    await pending;
    expect(seen.signal!.aborted).toBe(true);
    await Bun.sleep(60);
    expect(app.get(Store).written).toEqual(['a']);
  });

  // graphql 17 aborts its execution signal (info.getAbortSignal()); 16 has only the call's.
  test("a client that leaves while a subscription's interceptor runs closes the source", async () => {
    const { app } = await create();
    const client = new AbortController();
    const pending = app
      .handle('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ query: 'subscription { ticks }' }),
        signal: client.signal,
      })
      .catch(() => undefined);

    while (!held.entered) await Bun.sleep(1);

    client.abort();
    held.release();
    await pending;

    while (!held.closed) await Bun.sleep(1);

    expect(held.closed).toBe(true);
  });
});

describe('subscriptions over SSE', () => {
  // graphql 17 rejects the aborted execution (its next(), or its return() while an event's
  // resolve runs): nothing went wrong, nothing to report.
  test.each([
    ['pings', 'live'],
    ['pings', 'app.handle'],
    ['slowPings', 'live'],
    ['slowPings', 'app.handle'],
  ] as const)(
    'a client that disconnects from %s is not reported as an error (%s)',
    async (field, transport) => {
      const { app, errors } = await create();
      const init = {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ query: `subscription { ${field} }` }),
      };
      const res =
        transport === 'live'
          ? await fetch(`${(await listenLocal(app)).url.href}graphql`, init)
          : await app.handle('/graphql', init);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';

      while (!text.includes(`"${field}":1`)) text += decoder.decode((await reader.read()).value);

      await Bun.sleep(10);
      await reader.cancel();
      await Bun.sleep(150);
      expect(errors).toEqual([]);
    },
  );
});
