/**
 * graphql-ws: a socket closing under a running subscription aborts it, and that abort is not
 * an unhandled error; any other error still is.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application } from 'bunavel';
import {
  GraphQLError,
  GraphQLModule,
  PubSub,
  Query,
  Resolver,
  Subscription,
} from 'bunavel/graphql';
import { createClient } from 'graphql-ws';
import { isAbort } from '../packages/graphql/src/transport/is-abort';
import { listenLocal } from './fixtures/listen';

const events = new PubSub<{ tick: number }>();
const unhandled: unknown[] = [];

@Resolver()
class Ticks {
  @Query(() => String)
  hello(): string {
    return 'hi';
  }

  @Subscription(() => String)
  async *tick(): AsyncGenerator<string> {
    for await (const n of events.subscribe('tick')) yield String(n);
  }
}

let app: Application;
let url: string;

beforeAll(async () => {
  @Module({ imports: [GraphQLModule.forRoot({ subscriptions: {} })], providers: [Ticks] })
  class M {}
  app = await Bunavel.create(M);
  app.onUnhandledError = (error) => void unhandled.push(error);
  const server = await listenLocal(app);

  url = `ws://${server.hostname}:${server.port}/graphql`;
});
afterAll(() => app.close());

const until = async (check: () => boolean) => {
  const end = Date.now() + 2000;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(2);
  }
};

describe('graphql-ws: closing under a running subscription', () => {
  test('the abort is not reported as an unhandled error', async () => {
    const client = createClient({ url, webSocketImpl: WebSocket, retryAttempts: 0 });
    const it = client.iterate<{ tick: string }>({ query: 'subscription { tick }' });
    const first = it.next();

    await until(() => events.subscriberCount('tick') === 1);
    events.publish('tick', 1);
    expect((await first).value).toEqual({ data: { tick: '1' } });
    // Completed by the client while the server waits for the next event, then the socket goes.
    await it.return?.();
    await Bun.sleep(10);
    await client.dispose();
    await Bun.sleep(20);
    expect(unhandled).toEqual([]);
  });

  test('isAbort: only the abort itself, not other errors', () => {
    const controller = new AbortController();

    controller.abort();
    const { signal } = controller;
    const wrap = (cause: unknown) =>
      new GraphQLError('x', { originalError: cause instanceof Error ? cause : undefined });

    expect(isAbort(wrap(signal.reason), signal)).toBe(true);
    expect(isAbort(wrap(new DOMException('gone', 'AbortError')), signal)).toBe(true);
    expect(isAbort(wrap(new Error('database down')), signal)).toBe(false);
    expect(isAbort(new GraphQLError('no cause'), signal)).toBe(false);
  });
});
