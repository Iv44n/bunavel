// Modules that work in the background start in a standalone context, run while it is open,
// and stop (draining what is in flight) on close(), with no HTTP server involved.
import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import {
  Bunavel,
  Injectable,
  InjectionToken,
  Module,
  type StandaloneApplicationContext,
} from 'bunavel';
import { EventEmitter, EventsModule, OnEvent } from 'bunavel/events';
import { Inngest, InngestModule } from 'bunavel/inngest';
import {
  ClientProxy,
  ClientsModule,
  MessagePattern,
  Transport,
  injectClient,
} from 'bunavel/microservices';
import { Outbox, OutboxModule } from 'bunavel/outbox';
import { Processor, QueueModule, queueToken, type Job } from 'bunavel/queue';
import { Interval, ScheduleModule } from 'bunavel/schedule';
import { WebhookEndpoints, Webhooks, WebhooksModule } from 'bunavel/webhooks';
import { FakeWebhookReceiver } from 'bunavel/webhooks/testing';
import { Workflow, WorkflowClient, WorkflowsModule, type WorkflowContext } from 'bunavel/workflows';
import { closeAll, startTcp, until } from './fixtures/microservices-helpers';

const quiet = { debug() {}, info() {}, log() {}, warn() {}, error() {} };
const open: StandaloneApplicationContext[] = [];
const dbs: SQL[] = [];

afterEach(async () => {
  while (open.length) await open.pop()!.close();

  while (dbs.length) await dbs.pop()!.close();

  await closeAll();
});

async function context(root: Function): Promise<StandaloneApplicationContext> {
  const ctx = await Bunavel.createApplicationContext(root as never, { logger: quiet });

  open.push(ctx);

  return ctx;
}

function memory(): SQL {
  const sql = new SQL(':memory:');

  dbs.push(sql);

  return sql;
}

describe('background modules in a standalone context', () => {
  test('schedule: @Interval jobs run while open and stop on close()', async () => {
    @Injectable()
    class Ticker {
      count = 0;
      @Interval(10)
      tick() {
        this.count++;
      }
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Ticker] })
    class M {}
    const ctx = await context(M);
    const ticker = ctx.get(Ticker);

    await until(() => ticker.count >= 2);
    await ctx.close();
    const after = ticker.count;

    await Bun.sleep(40);
    expect(ticker.count).toBe(after);
  });

  test('events: close() waits for async listeners still running', async () => {
    let finished = false;

    @Injectable()
    class Listener {
      @OnEvent('report.requested', { async: true })
      async build() {
        await Bun.sleep(40);
        finished = true;
      }
    }
    @Module({ imports: [EventsModule.forRoot()], providers: [Listener] })
    class M {}
    const ctx = await context(M);

    ctx.get(EventEmitter).emit('report.requested', {});
    await ctx.close();
    expect(finished).toBe(true);
  });

  test('workflows: the worker runs instances in the background and stops on close()', async () => {
    const ran: string[] = [];

    @Workflow('ctx-greet')
    class Greet {
      async run(c: WorkflowContext, name: string) {
        return c.step('hello', () => {
          ran.push(name);

          return `hello ${name}`;
        });
      }
    }
    @Module({
      imports: [WorkflowsModule.forRoot({ logger: quiet, worker: { pollInterval: 10 } })],
      providers: [Greet],
    })
    class M {}
    const ctx = await context(M);
    const client = ctx.get(WorkflowClient);

    expect(await client.startAndWait(Greet, 'ada', {}, { timeout: '5s' })).toBe('hello ada');
    await ctx.close();
    expect(ran).toEqual(['ada']);
  });

  test('outbox relay and webhook worker: a dispatched webhook is delivered by the background loops', async () => {
    const fake = new FakeWebhookReceiver();

    @Module({
      imports: [
        OutboxModule.forRoot({ sql: memory(), logger: quiet, relay: { pollInterval: '20ms' } }),
        WebhooksModule.forRoot({
          eventTypes: ['order.shipped'],
          transport: fake,
          logger: quiet,
          worker: { pollInterval: '20ms' },
        }),
      ],
    })
    class M {}
    const ctx = await context(M);
    const scope = { tenant: 'acme' };

    await ctx.get(WebhookEndpoints).create(scope, {
      url: 'https://hooks.example.com/',
      eventTypes: ['*'],
    });
    const webhooks = ctx.get(Webhooks);

    await ctx
      .get(Outbox)
      .transaction((tx) =>
        webhooks.dispatch(tx, { type: 'order.shipped', tenant: 'acme', data: { n: 1 } }),
      );
    await until(() => fake.sent.length === 1, 5000);
    expect(fake.sent[0]!.data).toEqual({ n: 1 });
    await ctx.close();
  });

  test('microservice clients: connected while open, closed by close()', async () => {
    @Injectable()
    class Users {
      @MessagePattern('users.get')
      get(id: string) {
        return { id };
      }
    }
    @Module({ providers: [Users] })
    class UsersService {}
    const { port } = await startTcp(UsersService);

    @Injectable()
    class Caller {
      readonly users = injectClient('USERS');
    }
    @Module({
      imports: [
        ClientsModule.register([
          { name: 'USERS', transport: Transport.TCP, options: { host: '127.0.0.1', port } },
        ]),
      ],
      providers: [Caller],
    })
    class M {}
    const ctx = await context(M);
    const users = ctx.get(Caller).users;

    expect(users).toBeInstanceOf(ClientProxy);
    expect(await users.send('users.get', 'a')).toEqual({ id: 'a' });
    expect(users.connected).toBe(true);
    await ctx.close();
    expect(users.connected).toBe(false);
  });

  test('inngest: the module boots in serve mode without a server, and its client is usable', async () => {
    const TOKEN = new InjectionToken<string>('T');

    @Module({
      imports: [InngestModule.forRoot({ id: 'ctx-app', isDev: true })],
      providers: [{ provide: TOKEN, useValue: 'ok' }],
    })
    class M {}
    const ctx = await context(M);

    expect(ctx.get(Inngest)).toBeInstanceOf(Inngest);
    expect(ctx.get(TOKEN)).toBe('ok');
    await ctx.close();
  });

  test.skipIf(!process.env.TEST_REDIS_URL)(
    'queue: workers process jobs while open; close() lets the active job finish',
    async () => {
      const done: string[] = [];

      @Processor('ctx-jobs')
      class Jobs {
        async process(job: Job) {
          await Bun.sleep(50);
          done.push(job.name);
        }
      }
      @Module({
        imports: [
          QueueModule.forRoot({
            connection: process.env.TEST_REDIS_URL!,
            prefix: `ctx-${crypto.randomUUID()}`,
          }),
          QueueModule.registerQueue({ name: 'ctx-jobs' }),
        ],
        providers: [Jobs],
      })
      class M {}
      const ctx = await context(M);

      await ctx.get(queueToken('ctx-jobs')).add('first', {});
      await until(() => done.length === 1, 5000);
      await ctx.get(queueToken('ctx-jobs')).add('second', {});
      await Bun.sleep(20); // picked up, still running
      await ctx.close();
      expect(done).toEqual(['first', 'second']);
    },
  );
});
