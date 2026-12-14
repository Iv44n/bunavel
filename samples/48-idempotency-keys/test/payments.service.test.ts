import { expect, test } from 'bun:test';
import { BadRequestException } from 'bunavel';
import { Test } from 'bunavel/testing';
import { PaymentsModule } from '../src/payments/payments.module';
import { PaymentsService } from '../src/payments/payments.service';

// The service alone has no protection: two calls are two charges. That is what the keys are for.
test('every call charges, and a refund cannot exceed the payment', async () => {
  const moduleRef = await Test.createTestingModule(PaymentsModule).compile();
  const payments = moduleRef.get(PaymentsService);

  payments.latencyMs = 0;

  const input = { customer: 'ada', amount: 1000, currency: 'EUR' as const };
  const a = await payments.charge(input);

  await payments.charge(input);
  expect(payments.findAll()).toHaveLength(2);

  await payments.refund(a.id, 600);
  await expect(payments.refund(a.id, 600)).rejects.toThrow(BadRequestException);
  expect(payments.findOne(a.id).refunded).toBe(600);
  await moduleRef.close();
});

test('concurrent refunds cannot exceed the payment', async () => {
  const moduleRef = await Test.createTestingModule(PaymentsModule).compile();
  const payments = moduleRef.get(PaymentsService);

  payments.latencyMs = 20;

  const a = await payments.charge({ customer: 'ada', amount: 1000, currency: 'EUR' });
  const results = await Promise.allSettled([
    payments.refund(a.id, 600),
    payments.refund(a.id, 600),
  ]);

  expect(results.map((r) => r.status).toSorted()).toEqual(['fulfilled', 'rejected']);
  expect(payments.findOne(a.id)).toMatchObject({ refunded: 600, refunds: [{ amount: 600 }] });
  await moduleRef.close();
});
