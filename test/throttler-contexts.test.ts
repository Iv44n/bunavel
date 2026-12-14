/**
 * ThrottlerGuard on GraphQL resolvers (over HTTP and graphql-ws), which have no `server` to
 * ask for the socket address. Microservice messages: throttler-messages.test.ts.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, UseGuards, type Application } from 'bunavel';
import {
  Context,
  GraphQLModule,
  Mutation,
  Query,
  Resolver,
  type GraphQLContext,
  type GraphQLModuleOptions,
} from 'bunavel/graphql';
import {
  Throttle,
  ThrottlerException,
  ThrottlerGuard,
  ThrottlerModule,
  clientIp,
  seconds,
} from 'bunavel/throttler';
import { createClient, type Client } from 'graphql-ws';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];
const clients: Client[] = [];

afterEach(async () => {
  while (clients.length) await clients.pop()!.dispose();

  while (apps.length) await apps.pop()!.close();
});

const throttler = (trustProxy?: boolean) =>
  ThrottlerModule.forRoot({ throttlers: [{ ttl: seconds(10), limit: 2 }], trustProxy });

@Resolver()
class Limited {
  @Query(() => String)
  hello(): string {
    return 'hi';
  }

  @Query(() => String)
  @Context()
  ip(context: GraphQLContext): string {
    return clientIp(context.http) ?? 'none';
  }

  @Mutation(() => String)
  @UseGuards(ThrottlerGuard)
  signIn(): string {
    return 'ok';
  }

  @Mutation(() => String)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 1 } })
  reset(): string {
    return 'sent';
  }
}

async function boot(
  trustProxy?: boolean,
  formatError?: GraphQLModuleOptions['formatError'],
): Promise<{ app: Application; url: string }> {
  @Module({
    imports: [throttler(trustProxy), GraphQLModule.forRoot({ subscriptions: {}, formatError })],
    providers: [Limited],
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);
  const server = await listenLocal(app);

  return { app, url: `http://${server.hostname}:${server.port}/graphql` };
}

type Result = {
  data?: Record<string, string> | null;
  errors?: { extensions?: { code?: string; [key: string]: unknown } }[];
};

const signIn = async (url: string, headers: Record<string, string> = {}): Promise<Result> => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ query: 'mutation { signIn }' }),
  });

  return (await res.json()) as Result;
};

const code = (r: Result) => r.errors?.[0]?.extensions?.code;

describe('ThrottlerGuard on GraphQL resolvers', () => {
  test('counts calls per client IP over HTTP, then answers TOO_MANY_REQUESTS', async () => {
    const { url } = await boot();

    expect((await signIn(url)).data).toEqual({ signIn: 'ok' });
    expect((await signIn(url)).data).toEqual({ signIn: 'ok' });
    expect(code(await signIn(url))).toBe('TOO_MANY_REQUESTS');
  });

  test('@Throttle() on a field overrides the limit, in a window of its own', async () => {
    const { url } = await boot();

    const reset = async () => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'mutation { reset }' }),
      });

      return (await res.json()) as Result;
    };

    expect((await reset()).data).toEqual({ reset: 'sent' });
    expect(code(await reset())).toBe('TOO_MANY_REQUESTS');
    expect((await signIn(url)).data).toEqual({ signIn: 'ok' });
  });

  test('the error carries code and status only; formatError can add the wait', async () => {
    const plain = await boot();

    await signIn(plain.url);
    await signIn(plain.url);
    expect((await signIn(plain.url)).errors?.[0]?.extensions).toEqual({
      code: 'TOO_MANY_REQUESTS',
      status: 429,
    });

    const { url } = await boot(false, (formatted, error) => {
      const cause = error.originalError;

      if (!(cause instanceof ThrottlerException)) return formatted;

      const headers = cause.headers as Record<string, string>;

      return {
        ...formatted,
        extensions: { ...formatted.extensions, retryAfter: Number(headers['retry-after']) },
      };
    });

    await signIn(url);
    await signIn(url);
    expect((await signIn(url)).errors?.[0]?.extensions).toEqual({
      code: 'TOO_MANY_REQUESTS',
      status: 429,
      retryAfter: 10,
    });
  });

  test('with trustProxy, buckets follow the forwarded address', async () => {
    const { url } = await boot(true);
    const from = (ip: string) => signIn(url, { 'x-forwarded-for': ip });

    await from('203.0.113.1');
    await from('203.0.113.1');
    expect(code(await from('203.0.113.1'))).toBe('TOO_MANY_REQUESTS');
    expect((await from('203.0.113.2')).data).toEqual({ signIn: 'ok' });
  });

  test('aliased fields of one request count separately', async () => {
    const { url } = await boot();
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'mutation { a: signIn b: signIn c: signIn }' }),
    });
    const body = (await res.json()) as { errors?: { path: string[] }[] };

    expect(body.errors?.map((e) => e.path[0])).toEqual(['c']);
  });

  test('app.handle() (no socket address) shares one bucket instead of failing', async () => {
    const { app, url } = await boot();

    const viaHandle = async () => {
      const res = await app.handle(
        new Request(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query: 'mutation { signIn }' }),
        }),
      );

      return (await res.json()) as Result;
    };

    expect((await viaHandle()).data).toEqual({ signIn: 'ok' });
    await viaHandle();
    expect(code(await viaHandle())).toBe('TOO_MANY_REQUESTS');
  });

  test('over graphql-ws, every operation counts against the connection', async () => {
    const { url } = await boot();
    const client = createClient({
      url: url.replace('http:', 'ws:'),
      webSocketImpl: WebSocket,
      retryAttempts: 0,
      lazy: true,
    });

    clients.push(client);

    const run = async () => {
      for await (const r of client.iterate<{ signIn: string }>({ query: 'mutation { signIn }' }))
        return r as Result;

      throw new Error('no result');
    };

    expect((await run()).data).toEqual({ signIn: 'ok' });
    expect((await run()).data).toEqual({ signIn: 'ok' });
    expect(code(await run())).toBe('TOO_MANY_REQUESTS');
    // The same client's HTTP requests share the bucket: the address is the same.
    expect(code(await signIn(url))).toBe('TOO_MANY_REQUESTS');
  });

  test("clientIp(context.http) in a resolver over graphql-ws is the socket's address", async () => {
    const { url } = await boot();
    const client = createClient({
      url: url.replace('http:', 'ws:'),
      webSocketImpl: WebSocket,
      retryAttempts: 0,
    });

    clients.push(client);

    for await (const r of client.iterate<{ ip: string }>({ query: '{ ip }' })) {
      expect(r.data).toEqual({ ip: '127.0.0.1' });

      break;
    }
  });
});
