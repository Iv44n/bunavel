import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Test, type TestingModule } from 'bunavel/testing';
import {
  ManualWorkflowClock,
  WorkflowClient,
  WorkflowWorker,
  WorkflowsModule,
} from 'bunavel/workflows';
import { FulfilOrder } from '../src/orders/fulfil-order.workflow';
import type { Order } from '../src/orders/interfaces/order.interface';
import { Approval } from '../src/orders/order.signals';
import { PaymentsModule } from '../src/payments/payments.module';
import { PaymentsService } from '../src/payments/payments.service';
import { StockModule } from '../src/stock/stock.module';
import { StockService } from '../src/stock/stock.service';

// The workflow on its own: in-memory store, a clock that moves only when told, no worker loop.
let app: TestingModule;
let workflows: WorkflowClient;
let worker: WorkflowWorker;
let clock: ManualWorkflowClock;

const order = (overrides: Partial<Order> = {}): Order => ({
  id: 1,
  item: 'widget',
  quantity: 2,
  amount: 1999,
  card: 'ok',
  ...overrides,
});

beforeEach(async () => {
  clock = new ManualWorkflowClock();
  app = await Test.createTestingModule({
    imports: [WorkflowsModule.forRoot({ clock, worker: false }), PaymentsModule, StockModule],
    providers: [FulfilOrder],
  }).compile();
  workflows = app.get(WorkflowClient);
  worker = app.get(WorkflowWorker);
});

afterEach(() => app.close());

test('an approved order is charged once, cools off and ships', async () => {
  const { id } = await workflows.start(FulfilOrder, order({ card: 'flaky' }), { id: 'order-1' });

  // The first charge attempt fails, and the retry waits out its backoff, suspended.
  await worker.drain();
  expect((await workflows.getStatus(id)).status).toBe('suspended');
  expect(app.get(PaymentsService).charges.size).toBe(0);

  clock.advance('1s');
  await worker.drain(); // the retry charges, then the workflow waits for the review
  expect(await workflows.getStatus(id)).toMatchObject({
    status: 'suspended',
    customStatus: { stage: 'awaiting-approval' },
  });

  await workflows.signal(id, Approval, { approved: true });
  await worker.drain({ advanceTimers: true }); // through the cool-off sleep

  expect(await workflows.result(id)).toEqual({
    orderId: 1,
    chargeId: 'ch_1_1',
    trackingNumber: 'TRK-1-WIDGET',
  });
  expect(app.get(PaymentsService).charges.size).toBe(1);
  expect(app.get(StockService).available('widget')).toBe(8);
});

test('a rejected order is refunded and its stock released', async () => {
  const { id } = await workflows.start(FulfilOrder, order());

  await workflows.signal(id, Approval, { approved: false }); // stored until the wait takes it
  await worker.drain({ advanceTimers: true });

  const info = await workflows.getStatus(id);

  expect(info.status).toBe('failed');
  expect(info.error?.message).toBe('rejected by the reviewer');
  expect([...app.get(PaymentsService).refunds]).toEqual(['ch_1_1']);
  expect(app.get(StockService).available('widget')).toBe(10);
});

test('an order nobody reviews fails when the review window ends', async () => {
  const { id } = await workflows.start(FulfilOrder, order());

  await worker.drain({ advanceTimers: true }); // jumps the clock past the 2-day timer

  expect((await workflows.getStatus(id)).error?.message).toBe('no review in time');
  expect(app.get(StockService).available('widget')).toBe(10);
});

test('a declined card is not retried, and only the stock is given back', async () => {
  const { id } = await workflows.start(FulfilOrder, order({ card: 'declined' }));

  await worker.drain({ advanceTimers: true });

  const info = await workflows.getStatus(id);

  expect(info.status).toBe('failed');
  // advanceTimers would have run any retry: one attempt means retryIf stopped it.
  expect(info.error?.message).toBe('step "charge" failed after 1 attempt(s): card declined');
  expect(app.get(PaymentsService).refunds.size).toBe(0);
  expect(app.get(StockService).available('widget')).toBe(10);
});

test('cancelling a waiting order runs the compensations', async () => {
  const { id } = await workflows.start(FulfilOrder, order());

  await worker.drain();
  await workflows.cancel(id, 'changed my mind');
  await worker.drain();

  expect((await workflows.getStatus(id)).status).toBe('cancelled');
  expect(app.get(PaymentsService).refunds.size).toBe(1);
  expect(app.get(StockService).available('widget')).toBe(10);
});

test('out of stock fails at once, with nothing to undo', async () => {
  const { id } = await workflows.start(FulfilOrder, order({ item: 'gadget', quantity: 5 }));

  await worker.drain({ advanceTimers: true });

  const info = await workflows.getStatus(id);

  expect(info.status).toBe('failed');
  expect(info.error?.message).toBe(
    'step "reserve-stock" failed after 1 attempt(s): not enough gadgets',
  );
  expect(app.get(PaymentsService).charges.size).toBe(0);
});
