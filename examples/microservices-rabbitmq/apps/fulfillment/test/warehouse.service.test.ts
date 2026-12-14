import { describe, expect, test } from 'bun:test';
import { TransientWarehouseError } from '../src/fulfillment/errors/transient-warehouse.error';
import { WarehouseService } from '../src/fulfillment/warehouse.service';

const order = (sku: string) => ({
  orderId: crypto.randomUUID(),
  customerEmail: 'ada@example.com',
  items: [{ sku, quantity: 1 }],
});

describe('WarehouseService', () => {
  test('quotes by the number of units', () => {
    const warehouse = new WarehouseService();

    expect(warehouse.quote([{ sku: 'mug', quantity: 1 }])).toEqual({
      shippingCents: 499,
      etaDays: 2,
    });
    expect(warehouse.quote([{ sku: 'mug', quantity: 11 }])).toEqual({
      shippingCents: 1999,
      etaDays: 5,
    });
  });

  test('flaky items fail once, broken items always', () => {
    const warehouse = new WarehouseService();
    const flaky = order('flaky-lamp');
    const broken = order('broken-chair');

    expect(() => warehouse.ship(flaky)).toThrow(TransientWarehouseError);
    expect(warehouse.ship(flaky)).toStartWith('TRK-');
    expect(() => warehouse.ship(broken)).toThrow('No such product: broken-chair');
    expect(() => warehouse.ship(broken)).toThrow('No such product: broken-chair');
  });
});
