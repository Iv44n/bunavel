import { describe, expect, test } from 'bun:test';
import { shippingFor, sumCents } from '../src/common/money';

describe('money', () => {
  test('shipping is free from 5000 cents', () => {
    expect(shippingFor(4999)).toBe(499);
    expect(shippingFor(5000)).toBe(0);
  });

  test('sums integer cents and refuses fractions', () => {
    expect(sumCents([1250, 1250, 899])).toBe(3399);
    expect(() => sumCents([19.99])).toThrow(TypeError);
  });
});
