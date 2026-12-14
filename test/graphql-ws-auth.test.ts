/**
 * graphql-ws and the request's user: each operation on a socket resolves it afresh, so a
 * sign-out (or an expired session) takes effect on an open socket at its next operation.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, UseGuards, type Application, type RequestContext } from 'bunavel';
import { AuthGuard, AuthModule } from 'bunavel/auth';
import {
  Context,
  GqlExecutionContext,
  GraphQLModule,
  Query,
  Resolver,
  type GraphQLContext,
} from 'bunavel/graphql';
import { createClient, type Client } from 'graphql-ws';
import { listenLocal } from './fixtures/listen';

/** Signed-in tokens: deleting one signs it out. */
const sessions = new Map<string, { id: string; email: string }>();
let lookups = 0;

function token(ctx: RequestContext): string | undefined {
  const params = ctx instanceof GqlExecutionContext ? ctx.context.connectionParams : undefined;

  return typeof params?.token === 'string'
    ? params.token
    : (ctx.headers.get('x-token') ?? undefined);
}

@Resolver()
@UseGuards(AuthGuard)
class Me {
  @Query(() => String)
  @Context()
  me(context: GraphQLContext): string {
    return context.http.user!.id as string;
  }
}

let app: Application;
let url: string;
const clients: Client[] = [];

beforeAll(async () => {
  @Module({
    imports: [
      AuthModule.forRoot({
        authenticate: async (ctx) => {
          lookups++;
          await Bun.sleep(1);
          const t = token(ctx);

          return t === undefined ? null : (sessions.get(t) ?? null);
        },
      }),
      GraphQLModule.forRoot({ subscriptions: {} }),
    ],
    providers: [Me],
  })
  class M {}
  app = await Bunavel.create(M);
  const server = await listenLocal(app);

  url = `http://${server.hostname}:${server.port}/graphql`;
});
afterAll(async () => {
  for (const c of clients) await c.dispose();

  await app.close();
});
beforeEach(() => {
  sessions.clear();
  sessions.set('t1', { id: 'u1', email: 'ada@x.io' });
  lookups = 0;
});

type Result = {
  data?: Record<string, string> | null;
  errors?: { extensions?: { code?: string } }[];
};

/** One socket, kept open between operations (`connections` counts its opens). */
function socket(connectionParams: Record<string, unknown>) {
  const opened = { connections: 0 };
  const client = createClient({
    url: url.replace('http:', 'ws:'),
    webSocketImpl: WebSocket,
    connectionParams,
    retryAttempts: 0,
    lazy: false,
    on: { connected: () => void opened.connections++ },
  });

  clients.push(client);

  return Object.assign(
    async (query: string): Promise<Result> => {
      for await (const r of client.iterate({ query })) return r as Result;

      throw new Error('no result');
    },
    { opened },
  );
}

describe('graphql-ws: the user per operation', () => {
  test('a signed-out token is refused on the socket it was opened with', async () => {
    const run = socket({ token: 't1' });

    expect((await run('{ me }')).data).toEqual({ me: 'u1' });
    sessions.delete('t1');
    const after = await run('{ me }');

    expect(after.data).toBeNull();
    expect(after.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');
    expect(run.opened.connections).toBe(1);
  });

  test('a session renewed under the same token works again on the open socket', async () => {
    const run = socket({ token: 't1' });

    sessions.delete('t1');
    expect((await run('{ me }')).errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');
    sessions.set('t1', { id: 'u2', email: 'ada@x.io' });
    expect((await run('{ me }')).data).toEqual({ me: 'u2' });
    expect(run.opened.connections).toBe(1);
  });

  test('within one operation the user is resolved once, shared by its fields', async () => {
    const run = socket({ token: 't1' });

    expect((await run('{ a: me b: me c: me }')).data).toEqual({ a: 'u1', b: 'u1', c: 'u1' });
    expect(lookups).toBe(1);
    await run('{ me }');
    expect(lookups).toBe(2);
  });
});

describe('over HTTP', () => {
  test('one request resolves the user once for all its fields', async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token': 't1' },
      body: JSON.stringify({ query: '{ a: me b: me }' }),
    });

    expect(((await res.json()) as Result).data).toEqual({ a: 'u1', b: 'u1' });
    expect(lookups).toBe(1);
  });
});
