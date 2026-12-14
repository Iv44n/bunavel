import { afterAll, describe, expect, test } from 'bun:test';
import { HttpException } from 'bunavel';
import { HttpPaymentGateway } from '../src/payments/gateway/http-payment-gateway';

const PAYMENT = { orderId: 7, amountCents: 3898, currency: 'USD', idempotencyKey: 'order-7' };

describe('HttpPaymentGateway', () => {
  const requests: { headers: Headers; body: unknown }[] = [];
  // A stand-in for the provider's API on a free port, under a path prefix.
  const provider = Bun.serve({
    port: 0,
    routes: {
      '/api/v1/payments': {
        POST: async (req) => {
          requests.push({ headers: req.headers, body: await req.json() });

          return Response.json({ id: 'pay_123', checkout_url: 'https://pay.example.com/pay_123' });
        },
      },
      '/moved/v1/payments': () => Response.redirect('https://elsewhere.example/', 307),
      '/broken/v1/payments': () => new Response('no', { status: 500 }),
    },
  });
  const at = (path: string) => new HttpPaymentGateway(new URL(path, provider.url).href, 'sk_1');

  afterAll(() => provider.stop(true));

  test('creates a payment with the key and an idempotency key, keeping the path prefix', async () => {
    expect(await at('/api').createPayment(PAYMENT)).toEqual({
      providerPaymentId: 'pay_123',
      checkoutUrl: 'https://pay.example.com/pay_123',
    });
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer sk_1');
    expect(requests[0]!.headers.get('idempotency-key')).toBe('order-7');
    expect(requests[0]!.body).toEqual({ amount: 3898, currency: 'USD', reference: '7' });
  });

  const statusOf = (promise: Promise<unknown>) =>
    promise.then(
      () => 0,
      (error: unknown) => (error instanceof HttpException ? error.status : -1),
    );

  test('an error answer is a 502, a redirect or an unreachable provider a 503', async () => {
    expect(await statusOf(at('/broken').createPayment(PAYMENT))).toBe(502);
    expect(await statusOf(at('/moved').createPayment(PAYMENT))).toBe(503);
    expect(
      await statusOf(new HttpPaymentGateway('http://127.0.0.1:1', 'sk').createPayment(PAYMENT)),
    ).toBe(503);
  });
});
