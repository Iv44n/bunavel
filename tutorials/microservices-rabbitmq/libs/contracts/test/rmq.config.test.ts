import { describe, expect, test } from 'bun:test';
import { positiveInt, rmqConfig } from '../src';

describe('rmqConfig', () => {
  test('prefixes every queue', () => {
    expect(rmqConfig({ RMQ_QUEUE_PREFIX: 'x-' })).toMatchObject({
      quotesQueue: 'x-fulfillment.quotes',
      ordersQueue: 'x-fulfillment.orders',
      deadLetterQueue: 'x-fulfillment.dead',
      ordersEventsQueue: 'x-orders.events',
      requestTimeout: 5000,
    });
  });

  test('refuses a timeout that is not a positive integer', () => {
    for (const FULFILLMENT_TIMEOUT_MS of ['0', '-1', '2.5', 'soon']) {
      expect(() => rmqConfig({ FULFILLMENT_TIMEOUT_MS })).toThrow(
        'FULFILLMENT_TIMEOUT_MS must be a positive integer',
      );
    }
  });

  test('positiveInt falls back only when the value is unset', () => {
    expect(positiveInt('X', undefined, 7)).toBe(7);
    expect(positiveInt('X', '12', 7)).toBe(12);
    expect(() => positiveInt('RETRY_DELAY_MS', '', 7)).toThrow('RETRY_DELAY_MS');
  });
});
