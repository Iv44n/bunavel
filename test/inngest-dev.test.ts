import { afterAll, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject, type Application } from 'bunavel';
import {
  Inngest,
  InngestFunction,
  InngestModule,
  InngestRegistry,
  eventType,
  type InngestContext,
  type InngestModuleOptions,
} from 'bunavel/inngest';
import { z } from 'zod';
import { serveLocal } from './fixtures/listen';

// Against a real Inngest dev server, e.g.
//   docker run --rm -p 18288:8288 -p 18289:8289 inngest/inngest:latest inngest dev --no-discovery
//   TEST_INNGEST_DEV_URL=http://localhost:18288 TEST_INNGEST_APP_HOST=host.docker.internal \
//     TEST_INNGEST_CONNECT_GATEWAY_URL=ws://localhost:18289/v0/connect bun test
// TEST_INNGEST_APP_HOST is the host the dev server reaches this app on (default localhost).
// Connect workers dial the dev server's gateway (port 8289), which it advertises as
// ws://localhost:8289/v0/connect: publish it on 8289 or set TEST_INNGEST_CONNECT_GATEWAY_URL.
const DEV_URL = process.env.TEST_INNGEST_DEV_URL;
const GATEWAY_URL = process.env.TEST_INNGEST_CONNECT_GATEWAY_URL;

if (process.env.TEST_REQUIRE_SERVICES && !DEV_URL)
  throw new Error('TEST_INNGEST_DEV_URL is required when TEST_REQUIRE_SERVICES is set');

const started = eventType('it/order.started', { schema: z.object({ orderId: z.string() }) });
const approvedEvent = eventType('it/order.approved', {
  schema: z.object({ orderId: z.string(), by: z.string() }),
});

class Ledger {
  readonly log: string[] = [];
  waiting = false;
  result: unknown = undefined;
}

class Workflow {
  private readonly ledger = inject(Ledger);

  @InngestFunction({ id: 'order-flow', triggers: [started], retries: 0 })
  async run({ event, step }: InngestContext<[typeof started]>) {
    const charged = await step.run('charge', () => {
      this.ledger.log.push(`charge ${event.data.orderId}`);

      return { amount: 10 };
    });

    await step.sleep('cool-off', '1s');
    await step.run('mark-waiting', () => {
      this.ledger.waiting = true;
    });
    const approval = await step.waitForEvent('approval', {
      event: approvedEvent,
      timeout: '30s',
      match: 'data.orderId',
    });
    const result = { charged: charged.amount, by: approval?.data.by ?? null };

    await step.run('finish', () => {
      this.ledger.result = result;
    });

    return result;
  }
}

async function until(check: () => boolean, ms: number, what: string) {
  const deadline = Date.now() + ms;

  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);

    await Bun.sleep(100);
  }
}

describe.skipIf(!DEV_URL)('InngestModule against an Inngest dev server', () => {
  let app: Application | undefined;

  afterAll(async () => {
    await app?.close();
  });

  test('an event runs a multi-step function: step.run, step.sleep, step.waitForEvent', async () => {
    // Pick a free port first: the dev server needs the app's URL at sync time.
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = probe.port;

    await probe.stop(true);
    const host = process.env.TEST_INNGEST_APP_HOST ?? 'localhost';

    @Module({
      imports: [
        InngestModule.forRoot({
          id: `bunavel-it-${Date.now()}`,
          isDev: true,
          baseUrl: DEV_URL,
          events: [started, approvedEvent],
          serve: { serveOrigin: `http://${host}:${port}` },
        }),
      ],
      providers: [Ledger, Workflow],
    })
    class ItModule {}

    app = await Bunavel.create(ItModule);
    const server = await app.listen({ port, reusePort: false });

    // PUT asks the SDK to sync its functions with the dev server.
    const sync = await fetch(new URL('/api/inngest', server.url), { method: 'PUT' });

    expect(sync.status).toBe(200);

    const ledger = app.get(Ledger);
    const inngest = app.get(Inngest);
    const orderId = `o-${crypto.randomUUID()}`;

    // The dev server may need a moment after the sync before the trigger is live.
    await inngest.send(started.create({ orderId }));
    await until(() => ledger.waiting, 20_000, 'the function to reach waitForEvent');
    expect(ledger.log).toEqual([`charge ${orderId}`]);

    // Give the wait a moment to be registered, then resolve it.
    await Bun.sleep(500);
    await inngest.send(approvedEvent.create({ orderId, by: 'alice' }));
    await until(() => ledger.result !== undefined, 20_000, 'the function to finish');

    expect(ledger.result).toEqual({ charged: 10, by: 'alice' });
    // Memoized: the charge step ran once although the function was re-entered per step.
    expect(ledger.log).toEqual([`charge ${orderId}`]);
  }, 60_000);
});

const slowStarted = eventType('it/slow.started', { schema: z.object({ ms: z.number() }) });

class SlowLedger {
  stepStarted = false;
  stepDone = false;
}

class SlowJob {
  private readonly ledger = inject(SlowLedger);

  @InngestFunction({ id: 'slow-step', triggers: [slowStarted], retries: 0 })
  async run({ event, step }: InngestContext<[typeof slowStarted]>) {
    await step.run('work', async () => {
      this.ledger.stepStarted = true;
      await Bun.sleep(event.data.ms);
      this.ledger.stepDone = true;
    });
  }
}

describe.skipIf(!DEV_URL)('InngestModule mode: connect against an Inngest dev server', () => {
  const apps: Application[] = [];

  afterAll(async () => {
    while (apps.length) await apps.pop()!.close();
  });

  async function connectApp(
    providers: Function[],
    connect: InngestModuleOptions['connect'] = {},
    logger?: InngestModuleOptions['logger'],
  ) {
    @Module({
      imports: [
        InngestModule.forRoot({
          id: `bunavel-connect-it-${Date.now()}-${apps.length}`,
          isDev: true,
          baseUrl: DEV_URL,
          events: [started, approvedEvent, slowStarted],
          mode: 'connect',
          connect: { gatewayUrl: GATEWAY_URL, ...connect },
          ...(logger ? { logger } : {}),
        }),
      ],
      providers: providers as never[],
    })
    class ConnectIt {}
    const app = await Bunavel.create(ConnectIt);

    apps.push(app);
    await app.init();
    const registry = app.get(InngestRegistry);

    await registry.connected();

    return { app, registry };
  }

  function forget(app: Application) {
    apps.splice(apps.indexOf(app), 1);
  }

  test('a Connect worker runs a multi-step function: step.run, step.sleep, step.waitForEvent', async () => {
    const { app, registry } = await connectApp([Ledger, Workflow], { instanceId: 'it-worker-1' });

    expect(registry.connectionState).toBe('ACTIVE');
    expect(registry.connection?.connectionId).toBeString();
    // No HTTP route: the dev server reaches the functions over the worker's WebSocket.
    expect((await app.handle('/api/inngest')).status).toBe(404);

    const ledger = app.get(Ledger);
    const inngest = app.get(Inngest);
    const orderId = `o-${crypto.randomUUID()}`;

    await inngest.send(started.create({ orderId }));
    await until(() => ledger.waiting, 20_000, 'the function to reach waitForEvent');
    await Bun.sleep(500);
    await inngest.send(approvedEvent.create({ orderId, by: 'bob' }));
    await until(() => ledger.result !== undefined, 20_000, 'the function to finish');
    expect(ledger.result).toEqual({ charged: 10, by: 'bob' });
    expect(ledger.log).toEqual([`charge ${orderId}`]);
  }, 60_000);

  test('app.close() waits for an in-flight step before closing the connection', async () => {
    const { app, registry } = await connectApp([SlowLedger, SlowJob]);
    const ledger = app.get(SlowLedger);

    await app.get(Inngest).send(slowStarted.create({ ms: 1500 }));
    await until(() => ledger.stepStarted, 20_000, 'the step to start');
    expect(ledger.stepDone).toBe(false);
    await app.close();
    forget(app);
    expect(ledger.stepDone).toBe(true);
    expect(registry.connectionState).toBe('CLOSED');
  }, 60_000);

  test('shutdownTimeout bounds the wait; the cut-off is logged', async () => {
    const warnings: string[] = [];
    const logger = {
      info() {},
      debug() {},
      error() {},
      warn: (...args: unknown[]) => void warnings.push(String(args.at(-1))),
    };
    const { app } = await connectApp([SlowLedger, SlowJob], { shutdownTimeout: 300 }, logger);
    const ledger = app.get(SlowLedger);

    await app.get(Inngest).send(slowStarted.create({ ms: 3000 }));
    await until(() => ledger.stepStarted, 20_000, 'the step to start');
    const closing = Date.now();

    await app.close();
    forget(app);
    expect(Date.now() - closing).toBeLessThan(2000);
    expect(ledger.stepDone).toBe(false);
    expect(warnings).toContainEqual(expect.stringContaining('steps still running after 300 ms'));
    // Let the cut-off step end, so nothing of it runs into the next test file.
    await until(() => ledger.stepDone, 10_000, 'the cut-off step to end');
  }, 60_000);

  test('another app failing for good, then closing, leaves an ACTIVE connection alone', async () => {
    // A: worker-thread mode against an API whose connect reply is held, then unreadable.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const broken = serveLocal({
      async fetch(req) {
        if (new URL(req.url).pathname !== '/v0/connect/start') return Response.json({});

        await released;

        return new Response(new Uint8Array([0xff, 0xff, 0xff, 0xff]));
      },
    });

    try {
      const silent = { info() {}, warn() {}, error() {}, debug() {} };

      @Module({
        imports: [
          InngestModule.forRoot({
            id: `bunavel-connect-broken-${Date.now()}`,
            isDev: true,
            baseUrl: broken.url.href,
            logger: silent,
            mode: 'connect',
          }),
        ],
      })
      class Broken {}
      const a = await Bunavel.create(Broken);

      apps.push(a);
      await a.init();
      // B connects (its SDK worker thread starts) while A is still pending.
      const { app: b, registry } = await connectApp([Ledger, Workflow]);
      const id = registry.connection?.connectionId;

      release();
      await expect(a.get(InngestRegistry).connected()).rejects.toThrow();
      await a.close();
      forget(a);
      await Bun.sleep(1000);
      expect(registry.connectionState).toBe('ACTIVE');
      expect(registry.connection?.connectionId).toBe(id);
      // And it still runs steps.
      const ledger = b.get(Ledger);
      const orderId = `o-${crypto.randomUUID()}`;

      await b.get(Inngest).send(started.create({ orderId }));
      await until(() => ledger.waiting, 20_000, 'the function to reach waitForEvent');
    } finally {
      release();
      await broken.stop(true);
    }
  }, 60_000);
});
