import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Bunavel, Module, Test, inject, type Application } from 'bunavel';
import {
  InngestFunction,
  InngestModule,
  NonRetriableError,
  eventType,
  referenceFunction,
  type InngestContext,
} from 'bunavel/inngest';
import { createInngestTestEngine, testInngestFunction } from 'bunavel/inngest/testing';
import { z } from 'zod';

const orderPlaced = eventType('tt/order.placed', {
  schema: z.object({ orderId: z.string(), total: z.number() }),
});
const orderApproved = eventType('tt/order.approved', {
  schema: z.object({ orderId: z.string(), by: z.string() }),
});

class Payments {
  readonly charges: string[] = [];
  charge(orderId: string, total: number) {
    this.charges.push(orderId);

    return { chargeId: `ch_${orderId}`, total };
  }
}

const shipping = referenceFunction({ functionId: 'ship-order' });

class Orders {
  private readonly payments = inject(Payments);

  @InngestFunction({ id: 'process-order', triggers: [orderPlaced], retries: 3 })
  async process({ event, step }: InngestContext<[typeof orderPlaced]>) {
    const charge = await step.run('charge', () =>
      this.payments.charge(event.data.orderId, event.data.total),
    );

    await step.sleep('cool-off', '1d');
    const approval = await step.waitForEvent('approval', {
      event: orderApproved,
      timeout: '2d',
      match: 'data.orderId',
    });

    if (!approval) return { status: 'expired', chargeId: charge.chargeId };

    const shipment = await step.invoke('ship', { function: shipping, data: { id: 1 } });

    await step.sendEvent('notify', {
      name: 'tt/order.done',
      data: { orderId: event.data.orderId },
    });

    return { status: 'shipped', chargeId: charge.chargeId, by: approval.data.by, shipment };
  }

  @InngestFunction({ id: 'flaky', triggers: [orderPlaced] })
  async flaky({ event, step, attempt }: InngestContext<[typeof orderPlaced]>) {
    if (event.data.total < 0) throw new NonRetriableError('negative total');

    return step.run('maybe', () => {
      if (attempt < 2) throw new Error(`transient failure on attempt ${attempt}`);

      return `ok on attempt ${attempt}`;
    });
  }
}

@Module({
  imports: [
    InngestModule.forRoot({
      id: 'tt-app',
      isDev: true,
      // The SDK logs every failed step; these tests fail steps on purpose.
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    }),
  ],
  providers: [Payments, Orders],
})
class AppModule {}

const apps: Application[] = [];

async function create(fake?: Payments): Promise<Application> {
  const app = fake
    ? await Test.createTestingModule(AppModule).overrideProvider(Payments).useValue(fake).compile()
    : await Bunavel.create(AppModule);

  apps.push(app);

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

const placed = orderPlaced.create({ orderId: 'o_1', total: 25 });
const approvedBy = (by: string) => () => ({
  name: 'tt/order.approved',
  data: { orderId: 'o_1', by },
});

describe('testInngestFunction', () => {
  test('runs the DI-bound handler to completion with mocks for the waiting steps', async () => {
    // Not bootstrapped (no app.init()): nothing is mounted or synced.
    const app = await create();
    const run = await testInngestFunction(app, 'process-order', {
      events: [placed],
      steps: { approval: approvedBy('ada'), ship: () => ({ trackingNo: 'T1' }) },
    });

    expect(run.error).toBeUndefined();
    expect(run.result).toEqual({
      status: 'shipped',
      chargeId: 'ch_o_1',
      by: 'ada',
      shipment: { trackingNo: 'T1' },
    });
    expect(run.calls.map((c) => [c.tool, c.id])).toEqual([
      ['run', 'charge'],
      ['sleep', 'cool-off'],
      ['waitForEvent', 'approval'],
      ['invoke', 'ship'],
      ['sendEvent', 'notify'],
    ]);
    expect(run.calls[1]!.args).toEqual(['1d']);
    expect(run.calls[4]!.args).toEqual([{ name: 'tt/order.done', data: { orderId: 'o_1' } }]);
    // Memoized: the handler re-ran once per step, but the charge step ran once.
    expect(app.get(Payments).charges).toEqual(['o_1']);
    // @inngest/test's spies (bun's toHaveBeenCalled matchers only take bun mocks).
    expect(run.ctx.step.waitForEvent.mock.calls).toEqual([
      ['approval', expect.objectContaining({ timeout: '2d', match: 'data.orderId' })],
    ]);
    expect(await run.state.charge).toEqual({ chargeId: 'ch_o_1', total: 25 });
  });

  test('a mocked step.run does not run its callback', async () => {
    const app = await create();
    const run = await testInngestFunction(app, 'process-order', {
      events: [placed],
      steps: {
        charge: () => ({ chargeId: 'ch_mocked', total: 0 }),
        approval: () => null, // a waitForEvent timeout
      },
    });

    expect(run.result).toEqual({ status: 'expired', chargeId: 'ch_mocked' });
    expect(app.get(Payments).charges).toEqual([]);
  });

  test('step.sleep is skipped unless mocked; a mock runs instead', async () => {
    const app = await create();
    let slept = 0;
    const started = Date.now();
    const run = await testInngestFunction(app, 'process-order', {
      events: [placed],
      steps: { approval: () => null, 'cool-off': () => void slept++ },
    });

    expect(run.result).toMatchObject({ status: 'expired' });
    expect(slept).toBe(1);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('an unmocked waitForEvent or invoke fails the run, naming the step to mock', async () => {
    const app = await create();
    let run = await testInngestFunction(app, 'process-order', { events: [placed] });

    expect(run.result).toBeUndefined();
    expect(run.error).toMatchObject({
      message: expect.stringContaining("step.waitForEvent('approval') would wait for Inngest"),
    });

    run = await testInngestFunction(app, 'process-order', {
      events: [placed],
      steps: { approval: approvedBy('bo') },
    });
    expect(run.error).toMatchObject({
      message: expect.stringContaining("step.invoke('ship')"),
    });
  });

  test('errors: a failing step, a mocked step error, NonRetriableError; attempt is settable', async () => {
    const app = await create();
    let run = await testInngestFunction(app, 'flaky', { events: [placed] });

    expect(run.error).toMatchObject({ message: 'transient failure on attempt 0' });

    // Retries aren't run, but the handler can be run as a later attempt.
    run = await testInngestFunction(app, 'flaky', { events: [placed], attempt: 2 });
    expect(run.result).toBe('ok on attempt 2');
    expect(run.ctx.attempt).toBe(2);

    run = await testInngestFunction(app, 'flaky', {
      events: [placed],
      attempt: 2,
      steps: {
        maybe: () => {
          throw new Error('mocked outage');
        },
      },
    });
    expect(run.error).toMatchObject({ message: 'mocked outage' });
    await expect(run.state.maybe).rejects.toMatchObject({
      message: 'mocked outage',
      stepId: 'maybe',
    });

    run = await testInngestFunction(app, 'flaky', {
      events: [orderPlaced.create({ orderId: 'o_2', total: -1 })],
    });
    expect(run.error).toMatchObject({ name: 'NonRetriableError', message: 'negative total' });
  });

  test('a provider overridden in a testing module is what the handler calls', async () => {
    const fake = new Payments();

    fake.charge = (orderId) => ({ chargeId: `fake_${orderId}`, total: 0 });
    const app = await create(fake);
    const run = await testInngestFunction(app, 'process-order', {
      events: [placed],
      steps: { approval: () => null },
    });

    expect(run.result).toEqual({ status: 'expired', chargeId: 'fake_o_1' });
  });

  test('createInngestTestEngine exposes the @inngest/test engine (executeStep)', async () => {
    const app = await create();
    const t = createInngestTestEngine(app, 'process-order', { events: [placed] });
    const { result } = await t.executeStep('charge');

    expect(result).toEqual({ chargeId: 'ch_o_1', total: 25 });
  });

  test('an unknown id lists the registered ones', async () => {
    const app = await create();

    expect(() => createInngestTestEngine(app, 'nope')).toThrow(
      'No Inngest function "nope" (registered: process-order, flaky)',
    );
    expect(() => createInngestTestEngine(app, 'flaky', { attempt: -1 })).toThrow('attempt');
  });
});

class Loops {
  @InngestFunction({ id: 'loop-run' })
  async loopRun({ step }: InngestContext) {
    const out: unknown[] = [];

    for (let i = 0; i < 3; i++) {
      try {
        out.push(await step.run('work', () => i));
      } catch (error) {
        out.push(`caught ${(error as Error).name}: ${(error as Error).message}`);
      }
    }

    return out;
  }

  @InngestFunction({ id: 'loop-wait' })
  async loopWait({ step }: InngestContext) {
    const got: unknown[] = [];

    for (let i = 0; i < 2; i++)
      got.push(await step.waitForEvent('approval', { event: 'tt/x', timeout: '1h' }));

    return got;
  }

  @InngestFunction({ id: 'gateways' })
  async gateways({ step }: InngestContext) {
    const res = await step.fetch('https://api.example.com/rates');
    const answer = await step.ai.infer('ask', {
      model: step.ai.models.openai({ model: 'gpt-4o' }),
      body: { messages: [{ role: 'user', content: 'hi' }] },
    });
    const wrapped = await step.ai.wrap('wrapped', async () => 'local');

    return { status: res.status, answer, wrapped };
  }
}

const silent = { info() {}, warn() {}, error() {}, debug() {} };

describe('repeated step ids, gateway steps, logging', () => {
  @Module({
    imports: [InngestModule.forRoot({ id: 'tt-loops', isDev: true, logger: silent })],
    providers: [Loops],
  })
  class LoopsModule {}

  async function loops() {
    const app = await Bunavel.create(LoopsModule);

    apps.push(app);

    return app;
  }

  test('a repeated id is numbered: mocks, calls, state and errors use work, work:1, work:2', async () => {
    const run = await testInngestFunction(await loops(), 'loop-run', {
      steps: {
        'work:1': () => {
          throw new Error('second pass fails');
        },
      },
    });

    expect(run.error).toBeUndefined();
    expect(run.result).toEqual([0, 'caught Error: second pass fails', 2]);
    expect(run.calls.map((c) => c.id)).toEqual(['work', 'work:1', 'work:2']);
    expect(await run.state.work).toBe(0);
    await expect(run.state['work:1']).rejects.toMatchObject({
      message: 'second pass fails',
      stepId: 'work:1',
    });
    expect(await run.state['work:2']).toBe(2);
  });

  test('a looped waitForEvent: the unmocked pass is named by its numbered id', async () => {
    const app = await loops();
    let run = await testInngestFunction(app, 'loop-wait', { steps: { approval: () => null } });

    expect(run.error).toMatchObject({
      message: expect.stringContaining(
        "step.waitForEvent('approval:1') would wait for Inngest: mock it with steps: { 'approval:1'",
      ),
    });
    run = await testInngestFunction(app, 'loop-wait', {
      steps: { approval: () => null, 'approval:1': () => ({ name: 'tt/x', data: { n: 2 } }) },
    });
    expect(run.result).toEqual([null, { name: 'tt/x', data: { n: 2 } }]);
  });

  test('step.fetch and step.ai.infer fail unmocked, naming the step; ai.* are recorded and mockable', async () => {
    const app = await loops();
    let run = await testInngestFunction(app, 'gateways');

    expect(run.error).toMatchObject({
      message: expect.stringContaining(
        "step.fetch('step.fetch: api.example.com') would call Inngest's gateway",
      ),
    });
    run = await testInngestFunction(app, 'gateways', {
      steps: { 'step.fetch: api.example.com': () => new Response('{}', { status: 200 }) },
    });
    expect(run.error).toMatchObject({
      message: expect.stringContaining("step.ai.infer('ask') would call Inngest's AI gateway"),
    });
    run = await testInngestFunction(app, 'gateways', {
      steps: {
        'step.fetch: api.example.com': () => new Response('{}', { status: 201 }),
        ask: () => ({ choices: [{ message: { content: 'hello' } }] }),
      },
    });
    expect(run.result).toEqual({
      status: 201,
      answer: { choices: [{ message: { content: 'hello' } }] },
      wrapped: 'local',
    });
    expect(run.calls.map((c) => [c.tool, c.id])).toEqual([
      ['fetch', 'step.fetch: api.example.com'],
      ['ai.infer', 'ask'],
      ['ai.wrap', 'wrapped'],
    ]);
    expect(run.calls[0]!.args).toEqual(['https://api.example.com/rates']);
  });

  test("the SDK's step-error log is dropped unless the app set a logger", async () => {
    @Module({
      imports: [InngestModule.forRoot({ id: 'tt-quiet', isDev: true })],
      providers: [Loops],
    })
    class Quiet {}
    const app = await Bunavel.create(Quiet);

    apps.push(app);
    const errors = spyOn(console, 'error').mockImplementation(() => {});

    try {
      const run = await testInngestFunction(app, 'loop-wait');

      expect(run.error).toBeDefined();
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }

    const logged: unknown[] = [];
    const logger = { ...silent, error: (...args: unknown[]) => void logged.push(args[1]) };

    @Module({
      imports: [InngestModule.forRoot({ id: 'tt-logged', isDev: true, logger })],
      providers: [Loops],
    })
    class Logged {}
    const app2 = await Bunavel.create(Logged);

    apps.push(app2);
    await testInngestFunction(app2, 'loop-wait');
    expect(logged).toContain('Inngest step error');
  });
});
