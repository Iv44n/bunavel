import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { clientToken, type RmqContext } from 'bunavel/microservices';
import { Test, type TestingModule } from 'bunavel/testing';
import { FulfillmentController } from '../src/fulfillment/fulfillment.controller';
import { ORDER_EVENTS } from '../src/fulfillment/fulfillment.constants';
import { WarehouseService } from '../src/fulfillment/warehouse.service';

/** Stands in for the broker's RmqContext: records how the handler settled its message. */
function fakeContext(redelivered = false) {
  const ctx = {
    ack: mock(() => true),
    nack: mock((_options?: { requeue?: boolean }) => true),
    getMessage: () => ({ fields: { redelivered } }),
  };

  return { ctx, rmq: ctx as unknown as RmqContext };
}

const order = (sku: string) => ({
  orderId: crypto.randomUUID(),
  customerEmail: 'ada@example.com',
  items: [{ sku, quantity: 1 }],
});

// No broker: the events client is a fake whose emit we control.
describe('FulfillmentController', () => {
  const emit = mock(async (_pattern: string, _event: object) => {});
  let app: TestingModule;
  let controller: FulfillmentController;

  beforeAll(async () => {
    process.env.RETRY_DELAY_MS = '1';
    app = await Test.createTestingModule({
      // As a provider, so the test can get the instance and call its handlers directly.
      providers: [
        FulfillmentController,
        WarehouseService,
        { provide: clientToken(ORDER_EVENTS), useValue: { emit } },
      ],
    }).compile();
    controller = app.get(FulfillmentController);
  });

  afterAll(async () => {
    await app.close();
    delete process.env.RETRY_DELAY_MS;
  });

  beforeEach(() => {
    emit.mockReset();
    emit.mockImplementation(async () => {});
  });

  test('ships, reports, then acks', async () => {
    const { ctx, rmq } = fakeContext();
    const placed = order('mug');

    await controller.orderPlaced(placed, rmq);

    expect(emit).toHaveBeenCalledWith('order.shipped', {
      orderId: placed.orderId,
      trackingNumber: expect.stringMatching(/^TRK-/),
    });
    expect(ctx.ack).toHaveBeenCalledTimes(1);
    expect(ctx.nack).not.toHaveBeenCalled();
  });

  test('when the outcome cannot be published, requeues instead of acking', async () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    const placed = order('mug');
    const first = fakeContext();

    emit.mockImplementation(async () => {
      throw new Error('broker unreachable');
    });
    await controller.orderPlaced(placed, first.rmq);

    expect(first.ctx.ack).not.toHaveBeenCalled();
    expect(first.ctx.nack).toHaveBeenCalledWith({ requeue: true });

    // Delivered again once the broker is back: same tracking number, shipped only once.
    emit.mockImplementation(async () => {});

    const second = fakeContext(true);

    await controller.orderPlaced(placed, second.rmq);
    expect(second.ctx.ack).toHaveBeenCalledTimes(1);
    expect(app.get(WarehouseService).attemptsFor(placed.orderId)).toBe(1);
    quiet.mockRestore();
  });

  test('a failure report that cannot be published requeues too', async () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    const { ctx, rmq } = fakeContext();

    emit.mockImplementation(async () => {
      throw new Error('broker unreachable');
    });
    await controller.orderPlaced(order('broken-chair'), rmq);

    // Not dead-lettered yet: the orders API must hear about the failure first.
    expect(ctx.nack).toHaveBeenCalledWith({ requeue: true });
    expect(ctx.nack).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });

  test('retries a transient failure on the first delivery only', async () => {
    const first = fakeContext(false);
    const later = fakeContext(true);

    await controller.orderPlaced(order('flaky-lamp'), first.rmq);
    expect(first.ctx.nack).toHaveBeenCalledWith({ requeue: true });

    // A message delivered before (say, to a worker that died) isn't retried again.
    const placed = order('flaky-lamp');

    await controller.orderPlaced(placed, later.rmq);
    expect(later.ctx.nack).toHaveBeenCalledWith();
    expect(emit).toHaveBeenCalledWith('order.failed', {
      orderId: placed.orderId,
      reason: expect.stringContaining('timed out'),
    });
  });
});
