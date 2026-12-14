import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Sql, SqlModule } from 'bunavel/sql';
import { Test, type TestingModule, request } from 'bunavel/testing';
import {
  ManualWorkflowClock,
  WorkflowClient,
  WorkflowWorker,
  WorkflowsModule,
} from 'bunavel/workflows';
import { AppModule, DatabaseModule, OrderWorkflowsModule } from '../src/app.module';

const PG_URL = process.env.TEST_PG_URL;
// One database per run, so parallel runs on a shared server don't collide.
const DATABASE = `sample_50_workflows_${process.pid}`;

if (!PG_URL) console.warn('Skipping the orders e2e tests: TEST_PG_URL is not set');

/** The same server, the sample's own database. */
function databaseUrl(base: string, name: string) {
  const url = new URL(base);

  url.pathname = `/${name}`;

  return url.toString();
}

describe.skipIf(!PG_URL)('the orders API on Postgres', () => {
  let admin: SQL;
  let app: TestingModule;
  let worker: WorkflowWorker;

  beforeAll(async () => {
    admin = new SQL(PG_URL!);
    await admin.unsafe(`drop database if exists ${DATABASE} with (force)`);
    await admin.unsafe(`create database ${DATABASE}`);

    // The real AppModule, on the test database, with a manual clock and no background loop, so
    // the test decides when the worker runs and when timers are due.
    app = await Test.createTestingModule(AppModule)
      .overrideModule(DatabaseModule)
      .useModule(SqlModule.forRoot(databaseUrl(PG_URL!, DATABASE)))
      .overrideModule(OrderWorkflowsModule)
      .useModule(
        WorkflowsModule.forRoot({ store: {}, clock: new ManualWorkflowClock(), worker: false }),
      )
      .compile();
    worker = app.get(WorkflowWorker);
  });

  afterAll(async () => {
    await app?.close();
    await admin?.unsafe(`drop database if exists ${DATABASE} with (force)`);
    await admin?.close();
  });

  test('places, approves and ships an order', async () => {
    const placed = await request(app)
      .post('/orders')
      .send({ item: 'widget', quantity: 2, amount: 1999 })
      .expect(202)
      .json<{ id: number; workflowId: string }>();

    expect(placed).toEqual({ id: 1, workflowId: 'order-1' });

    await worker.drain();
    expect(await request(app).get('/orders/1').expect(200).json()).toEqual({
      id: 1,
      status: 'suspended',
      stage: { stage: 'awaiting-approval' },
      receipt: null,
      error: null,
    });

    const review = { approved: true };

    expect(await request(app).post('/orders/1/approval').send(review).json()).toEqual({
      accepted: true,
    });
    // The same review again is deduplicated by its signal id.
    expect(await request(app).post('/orders/1/approval').send(review).json()).toEqual({
      accepted: false,
    });

    await worker.drain({ advanceTimers: true }); // through the cool-off sleep
    expect(await request(app).get('/orders/1').json()).toMatchObject({
      status: 'completed',
      receipt: { orderId: 1, chargeId: 'ch_1_1', trackingNumber: 'TRK-1-WIDGET' },
    });
  });

  test('a cancelled order ends cancelled', async () => {
    const { id } = await request(app)
      .post('/orders')
      .send({ item: 'gadget', quantity: 1, amount: 500 })
      .json<{ id: number }>();

    await worker.drain();
    expect(await request(app).post(`/orders/${id}/cancel`).expect(202).json()).toEqual({
      accepted: true,
    });
    await worker.drain();
    expect(await request(app).get(`/orders/${id}`).json()).toMatchObject({ status: 'cancelled' });
  });

  test('an invalid order writes nothing', async () => {
    const sql = app.get(Sql);
    const workflows = app.get(WorkflowClient);

    const count = async () => {
      const [{ n }] = await sql<[{ n: number }]>`select count(*)::int as n from orders`;

      return { orders: n, workflows: (await workflows.list()).items.length };
    };

    const before = await count();

    expect(before).toEqual({ orders: 2, workflows: 2 }); // the two orders placed above

    await request(app).post('/orders').send({ item: '', quantity: 0, amount: 1 }).expect(400);
    expect(await count()).toEqual(before);
    await request(app).get('/orders/99').expect(404);
  });
});
