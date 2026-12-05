import { afterAll, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject, type Application } from 'bunavel';
import {
  Inngest,
  InngestFunction,
  InngestModule,
  eventType,
  type InngestContext,
} from 'bunavel/inngest';
import { z } from 'zod';

// Against a real Inngest dev server, e.g.
//   docker run --rm -p 18288:8288 inngest/inngest:latest inngest dev --no-discovery
//   TEST_INNGEST_DEV_URL=http://localhost:18288 TEST_INNGEST_APP_HOST=host.docker.internal bun test
// TEST_INNGEST_APP_HOST is the host the dev server reaches this app on (default localhost).
const DEV_URL = process.env.TEST_INNGEST_DEV_URL;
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
