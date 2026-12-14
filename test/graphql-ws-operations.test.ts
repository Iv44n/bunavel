/**
 * graphql-ws: what belongs to one operation (its user, state, request scope, the Context its
 * results are formatted with) and what doesn't outlive it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  ConflictException,
  Injectable,
  Module,
  REQUEST,
  Scope,
  UseGuards,
  inject,
  type Application,
} from 'bunavel';
import { AuthGuard, AuthModule } from 'bunavel/auth';
import {
  Args,
  Context,
  GqlExecutionContext,
  GraphQLModule,
  Mutation,
  PubSub,
  Query,
  Resolver,
  Subscription,
  type GraphQLContext,
} from 'bunavel/graphql';
import { createClient, type Client } from 'graphql-ws';
import { listenLocal } from './fixtures/listen';

const sessions = new Map<string, { id: string; email: string }>();
const ticks = new PubSub<{ tick: number }>();
const destroyed: number[] = [];
let made = 0;
let release: (() => void) | undefined;

class Boom extends Error {}

@Injectable({ scope: Scope.REQUEST })
class Probe {
  readonly req = inject(REQUEST);
  readonly n = ++made;

  onRequestDestroy() {
    destroyed.push(this.n);
  }
}

const userOf = (context: GraphQLContext) => String(context.http.user?.id ?? 'anonymous');

@Resolver()
@UseGuards(AuthGuard)
class Ops {
  private readonly probe = inject(Probe);

  @Query(() => String)
  @Context()
  me(context: GraphQLContext): string {
    return userOf(context);
  }

  @Query(() => String)
  @Context()
  async slow(context: GraphQLContext): Promise<string> {
    await new Promise<void>((r) => (release = r));

    return userOf(context);
  }

  @Mutation(() => String)
  @Args('value', () => String)
  @Context()
  stash(value: string, context: GraphQLContext): string {
    const before = context.http.state.get('stash');

    context.http.state.set('stash', value);

    return String(before ?? 'none');
  }

  @Query(() => String)
  boom(): string {
    throw new Boom('boom');
  }

  @Query(() => String)
  scoped(): string {
    const req = this.probe.req as { user?: { id: unknown } };

    return `${this.probe.n}:${String(req.user?.id)}`;
  }

  @Subscription(() => String)
  @Context()
  async *tick(context: GraphQLContext): AsyncGenerator<string> {
    for await (const n of ticks.subscribe('tick')) yield `${userOf(context)}:${n}`;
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
          await Bun.sleep(1);
          const params = ctx instanceof GqlExecutionContext ? ctx.context.connectionParams : {};

          return sessions.get(String(params?.token)) ?? null;
        },
      }),
      GraphQLModule.forRoot({ subscriptions: {} }),
    ],
    providers: [Probe, Ops],
  })
  class M {}
  app = await Bunavel.create(M);
  // Error mappers get the Context the result is formatted with: the operation's.
  app.mapErrors((error, ctx) =>
    error instanceof Boom ? new ConflictException(`as ${String(ctx.user?.id)}`) : undefined,
  );
  const server = await listenLocal(app);

  url = `ws://${server.hostname}:${server.port}/graphql`;
});
afterAll(async () => {
  for (const c of clients) await c.dispose();

  await app.close();
});
beforeEach(() => {
  sessions.clear();
  sessions.set('t1', { id: 'u1', email: 'ada@x.io' });
});

type Result = {
  data?: Record<string, string> | null;
  errors?: { message: string; extensions?: { code?: string } }[];
};

/** One socket, kept open between operations. */
function socket() {
  const client = createClient({
    url,
    webSocketImpl: WebSocket,
    connectionParams: { token: 't1' },
    retryAttempts: 0,
    lazy: false,
  });

  clients.push(client);

  return {
    client,
    run: async (query: string): Promise<Result> => {
      for await (const r of client.iterate({ query })) return r as Result;

      throw new Error('no result');
    },
  };
}

const until = async (check: () => boolean) => {
  const end = Date.now() + 2000;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(2);
  }
};

const code = (r: Result) => r.errors?.[0]?.extensions?.code;

describe('graphql-ws: one operation, one Context', () => {
  test('an operation in flight keeps its user; one started after a sign-out is refused', async () => {
    const { run } = socket();
    const first = run('{ slow }');

    await until(() => release !== undefined);
    sessions.delete('t1');
    expect(code(await run('{ me }'))).toBe('UNAUTHENTICATED');
    release!();
    release = undefined;
    expect((await first).data).toEqual({ slow: 'u1' });
  });

  test('state one operation writes is not visible to the next', async () => {
    const { run } = socket();

    expect((await run('mutation { stash(value: "a") }')).data).toEqual({ stash: 'none' });
    expect((await run('mutation { stash(value: "b") }')).data).toEqual({ stash: 'none' });
  });

  test('a running subscription keeps its user while a new operation is refused', async () => {
    const { client, run } = socket();
    const events = client.iterate<{ tick: string }>({ query: 'subscription { tick }' });
    const firstEvent = events.next();

    await until(() => ticks.subscriberCount('tick') === 1);
    ticks.publish('tick', 1);
    expect((await firstEvent).value).toEqual({ data: { tick: 'u1:1' } });
    sessions.delete('t1');
    expect(code(await run('{ me }'))).toBe('UNAUTHENTICATED');
    const secondEvent = events.next();

    ticks.publish('tick', 2);
    expect((await secondEvent).value).toEqual({ data: { tick: 'u1:2' } });
    await events.return?.();
  });

  test("results are formatted with the operation's Context (error mappers see its user)", async () => {
    const { run } = socket();
    const result = await run('{ boom }');

    expect(code(result)).toBe('CONFLICT');
    expect(result.errors?.[0]?.message).toBe('as u1');
  });

  test("each operation has its own request scope: REQUEST is the operation's Context", async () => {
    const { run } = socket();
    const a = (await run('{ scoped }')).data!.scoped!;
    const b = (await run('{ scoped }')).data!.scoped!;
    const [na, ua] = a.split(':');
    const [nb, ub] = b.split(':');

    expect([ua, ub]).toEqual(['u1', 'u1']);
    expect(na).not.toBe(nb);
    // Each ended when its operation completed, not when the socket closes.
    await until(() => destroyed.includes(Number(na)) && destroyed.includes(Number(nb)));
  });

  test('an id reused after Complete while its first operation still runs: each scope ends once', async () => {
    const ws = new WebSocket(url, 'graphql-transport-ws');
    const received: { id?: string; type: string; payload?: unknown }[] = [];
    const send = (message: object) => ws.send(JSON.stringify(message));

    ws.onmessage = (e) => received.push(JSON.parse(String(e.data)));
    await new Promise((r) => (ws.onopen = r));
    send({ type: 'connection_init', payload: { token: 't1' } });
    await until(() => received.some((m) => m.type === 'connection_ack'));
    const before = made;

    send({ id: '1', type: 'subscribe', payload: { query: '{ slow }' } });
    await until(() => release !== undefined);
    send({ id: '1', type: 'complete' });
    send({ id: '1', type: 'subscribe', payload: { query: '{ scoped }' } });
    await until(() => received.some((m) => m.type === 'next'));
    expect(received.find((m) => m.type === 'next')!.payload).toEqual({
      data: { scoped: `${before + 2}:u1` },
    });
    release!();
    release = undefined;
    const mine = () => destroyed.filter((n) => n > before).sort();

    await until(() => mine().length === 2);
    await Bun.sleep(20);
    // Both operations' probes, each destroyed exactly once.
    expect(mine()).toEqual([before + 1, before + 2]);
    ws.close();
  });
});
