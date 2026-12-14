import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { clientToken } from 'bunavel/microservices';
import { Test, type TestingModule } from 'bunavel/testing';
import { OrdersModule } from '../src/orders/orders.module';
import { QUOTES, SHIPMENTS } from '../src/orders/orders.constants';
import { OrdersService } from '../src/orders/orders.service';

const input = { customerEmail: 'ada@example.com', items: [{ sku: 'mug', quantity: 1 }] };

// No broker: both clients are fakes.
describe('OrdersService', () => {
  const emit = mock(async (_pattern: string, _event: object) => {});
  let app: TestingModule;
  let orders: OrdersService;

  beforeAll(async () => {
    app = await Test.createTestingModule(OrdersModule)
      .overrideProvider(clientToken(QUOTES))
      .useValue({ send: async () => ({ shippingCents: 499, etaDays: 2 }) } as never)
      .overrideProvider(clientToken(SHIPMENTS))
      .useValue({ emit } as never)
      .compile();
    orders = app.get(OrdersService);
  });

  afterAll(() => app.close());

  test('status events applied twice, or out of order, change an order once', async () => {
    const order = await orders.place('ada', input);

    orders.markShipped({ orderId: order.id, trackingNumber: 'TRK-1' });
    orders.markShipped({ orderId: order.id, trackingNumber: 'TRK-2' }); // a redelivery
    orders.markFailed({ orderId: order.id, reason: 'late' }); // an older event, arriving last

    expect(orders.findOne('ada', order.id)).toMatchObject({
      status: 'shipped',
      trackingNumber: 'TRK-1',
      failureReason: null,
    });
  });

  test('an order whose event the broker refused is not kept', async () => {
    emit.mockImplementationOnce(async () => {
      throw new Error('broker unreachable');
    });

    await expect(orders.place('grace', input)).rejects.toThrow('broker unreachable');
    expect(orders.findAll('grace')).toEqual([]);
  });

  test('customers only see their own orders', async () => {
    const order = await orders.place('ada', input);

    expect(orders.findOne('grace', order.id)).toBeUndefined();
    expect(orders.findAll('grace')).toEqual([]);
  });
});
