// Subscriptions: graphql-ws over Bun's WebSocket, and Server-Sent Events over HTTP.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Module,
  UseGuards,
  UseInterceptors,
  inject,
  type Application,
  type CanActivate,
  type Interceptor,
} from 'bunavel';
import {
  Args,
  Context,
  Field,
  GraphQLModule,
  Int,
  Mutation,
  ObjectType,
  PubSub,
  Query,
  Resolver,
  Subscription,
  type GqlExecutionContext,
  type GraphQLContext,
} from 'bunavel/graphql';
import { createClient, type Client } from 'graphql-ws';
import { listenLocal } from './fixtures/listen';

@ObjectType()
class Message {
  @Field(String) room!: string;
  @Field(String) text!: string;
}

type Events = { messageAdded: { messageAdded: Message }; tick: number };

class Chat {
  readonly pubSub = new PubSub<Events>();
}

class NoGuests implements CanActivate<GqlExecutionContext> {
  canActivate(ctx: GqlExecutionContext) {
    return ctx.context.connectionParams?.token !== 'guest' && ctx.headers.get('x-guest') === null;
  }
}

const seen: string[] = [];
const logging: Interceptor<GqlExecutionContext> = {
  async intercept(ctx, next) {
    seen.push(`${ctx.route.method} ${ctx.route.path}`);

    return next();
  },
};

@Resolver()
class ChatResolver {
  private readonly chat = inject(Chat);

  @Query(() => String)
  @Context()
  hello(context: GraphQLContext): string {
    return `hello ${String(context.connectionParams?.token ?? 'http')}`;
  }

  @Mutation(() => Message)
  @Args('room', () => String)
  @Args('text', () => String)
  send(room: string, text: string): Message {
    const message = { room, text };

    this.chat.pubSub.publish('messageAdded', { messageAdded: message });

    return message;
  }

  @Subscription(() => Message, {
    filter: (payload: Events['messageAdded'], args) => payload.messageAdded.room === args.room,
  })
  @UseGuards(NoGuests)
  @UseInterceptors(logging)
  @Args('room', () => String)
  messageAdded(_room: string) {
    return this.chat.pubSub.subscribe('messageAdded');
  }

  @Subscription(() => Int, { resolve: (n: number) => n * 10 })
  tick() {
    return this.chat.pubSub.subscribe('tick');
  }

  @Subscription(() => Int)
  async *countdown(): AsyncGenerator<number> {
    for (let i = 3; i > 0; i--) yield i;
  }
}

let app: Application;
let url: string;
const clients: Client[] = [];

beforeAll(async () => {
  @Module({
    imports: [
      GraphQLModule.forRoot({
        subscriptions: {
          onConnect: ({ connectionParams }) => connectionParams?.token !== 'banned',
        },
      }),
    ],
    providers: [Chat, ChatResolver],
  })
  class AppModule {}
  app = await Bunavel.create(AppModule);
  const server = await listenLocal(app);

  url = `ws://${server.hostname}:${server.port}/graphql`;
});
afterAll(async () => {
  for (const c of clients) await c.dispose();

  await app.close();
});

const client = (connectionParams?: Record<string, unknown>) => {
  const c = createClient({
    url,
    webSocketImpl: WebSocket,
    connectionParams,
    retryAttempts: 0,
    lazy: true,
  });

  clients.push(c);

  return c;
};

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(5);
  }
};

describe('graphql-ws over Bun WebSocket', () => {
  test('a subscription receives published events, filtered by its arguments', async () => {
    const chat = app.get(Chat);
    const c = client({ token: 'ada' });
    const it = c.iterate<{ messageAdded: Message }>({
      query: 'subscription { messageAdded(room: "a") { room text } }',
    });
    const first = it.next();

    await until(() => chat.pubSub.subscriberCount('messageAdded') === 1);
    await fetch(url.replace('ws:', 'http:'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query:
          'mutation { b: send(room: "b", text: "skip") { text } a: send(room: "a", text: "hi") { text } }',
      }),
    });
    expect((await first).value).toEqual({ data: { messageAdded: { room: 'a', text: 'hi' } } });
    expect(seen).toContain('SUBSCRIPTION Subscription.messageAdded');
    // Completing the operation returns the PubSub iterator: the subscriber is gone.
    await it.return?.();
    await until(() => chat.pubSub.subscriberCount('messageAdded') === 0);
  });

  test('a custom resolve maps each event; an async generator ends with complete', async () => {
    const chat = app.get(Chat);
    const c = client();
    const ticks = c.iterate<{ tick: number }>({ query: 'subscription { tick }' });
    const next = ticks.next();

    await until(() => chat.pubSub.subscriberCount('tick') === 1);
    chat.pubSub.publish('tick', 4);
    expect((await next).value).toEqual({ data: { tick: 40 } });
    await ticks.return?.();
    const values: number[] = [];

    for await (const r of c.iterate<{ countdown: number }>({ query: 'subscription { countdown }' }))
      values.push(r.data!.countdown);

    expect(values).toEqual([3, 2, 1]);
  });

  test('queries and connectionParams over the socket', async () => {
    const c = client({ token: 'ada' });
    const it = c.iterate<{ hello: string }>({ query: '{ hello }' });

    expect((await it.next()).value).toEqual({ data: { hello: 'hello ada' } });
  });

  test('a guard refusing the subscription sends an error result', async () => {
    const c = client({ token: 'guest' });
    const it = c.iterate({ query: 'subscription { messageAdded(room: "a") { text } }' });
    const r = await it.next();

    expect(r.value).toEqual({
      errors: [
        {
          message: 'Forbidden',
          locations: [{ line: 1, column: 16 }],
          path: ['messageAdded'],
          extensions: { code: 'FORBIDDEN', status: 403 },
        },
      ],
    });
  });

  test('validation errors come back as an Error message', async () => {
    const c = client();

    await expect(c.iterate({ query: 'subscription { nope }' }).next()).rejects.toEqual([
      expect.objectContaining({ message: expect.stringContaining('Cannot query field "nope"') }),
    ]);
  });

  test('onConnect refusing closes the socket with 4403', async () => {
    const c = createClient({
      url,
      webSocketImpl: WebSocket,
      connectionParams: { token: 'banned' },
      retryAttempts: 0,
      lazy: true,
    });

    clients.push(c);
    const error = await c
      .iterate({ query: '{ hello }' })
      .next()
      .catch((e: unknown) => e);

    expect((error as CloseEvent).code).toBe(4403);
  });

  test('a socket without the graphql-transport-ws subprotocol is closed with 4406', async () => {
    const ws = new WebSocket(url);
    const closed = new Promise<CloseEvent>((resolve) => ws.addEventListener('close', resolve));

    expect((await closed).code).toBe(4406);
  });

  test('a foreign Origin is refused before the upgrade', async () => {
    const res = await fetch(url.replace('ws:', 'http:'), {
      headers: {
        upgrade: 'websocket',
        connection: 'upgrade',
        origin: 'https://evil.example',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      },
    });

    expect(res.status).toBe(403);
  });
});

describe('subscriptions over Server-Sent Events', () => {
  test('Accept: text/event-stream streams next events, then complete', async () => {
    const res = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: 'subscription { countdown }' }),
    });

    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const text = await res.text();

    expect(text).toContain('event: next\ndata: {"data":{"countdown":3}}');
    expect(text).toContain('event: next\ndata: {"data":{"countdown":1}}');
    expect(text.trimEnd()).toEndWith('event: complete\ndata:');
  });

  test('a query over SSE is one next and complete; a subscription without it is refused', async () => {
    const res = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: '{ hello }' }),
    });
    const text = await res.text();

    expect(text).toContain('event: next\ndata: {"data":{"hello":"hello http"}}');
    const plain = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'subscription { countdown }' }),
    });

    expect(plain.status).toBe(400);
    expect(
      ((await plain.json()) as { errors: Array<{ message: string }> }).errors[0]!.message,
    ).toContain('WebSocket');
  });

  test('a client that disconnects ends the subscription', async () => {
    const chat = app.get(Chat);
    const abort = new AbortController();
    const res = await fetch(url.replace('ws:', 'http:'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: 'subscription { tick }' }),
      signal: abort.signal,
    });
    const reader = res.body!.getReader();

    await reader.read();
    await until(() => chat.pubSub.subscriberCount('tick') === 1);
    chat.pubSub.publish('tick', 1);
    const chunk = new TextDecoder().decode((await reader.read()).value);

    expect(chunk).toContain('{"data":{"tick":10}}');
    abort.abort();
    await until(() => chat.pubSub.subscriberCount('tick') === 0);
  });
});

describe('without subscriptions', () => {
  test('an upgrade is refused when the schema has no Subscription type', async () => {
    @Resolver()
    class R {
      @Query(() => String) q() {
        return '';
      }
    }
    @Module({ imports: [GraphQLModule.forRoot()], providers: [R] })
    class M {}
    const a = await Bunavel.create(M);

    try {
      const server = await listenLocal(a);
      const res = await fetch(`http://${server.hostname}:${server.port}/graphql`, {
        headers: {
          upgrade: 'websocket',
          connection: 'upgrade',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        },
      });

      expect(res.status).toBe(400);
    } finally {
      await a.close();
    }
  });

  test('app.close() closes open subscription sockets', async () => {
    @Module({ imports: [GraphQLModule.forRoot()], providers: [Chat, ChatResolver] })
    class M {}
    const a = await Bunavel.create(M);
    const server = await listenLocal(a);
    const c = createClient({
      url: `ws://${server.hostname}:${server.port}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
    });
    const it = c.iterate({ query: 'subscription { tick }' });
    const pending = it.next().catch((e: unknown) => e);

    await until(() => a.get(Chat).pubSub.subscriberCount('tick') === 1);
    await a.close();
    expect(((await pending) as CloseEvent).code).toBe(1001);
    expect(a.get(Chat).pubSub.subscriberCount('tick')).toBe(0);
    await c.dispose();
  });
});
