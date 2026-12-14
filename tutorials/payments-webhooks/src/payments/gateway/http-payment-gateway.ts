import { HttpException, ServiceUnavailableException } from 'bunavel';
import { z } from 'zod';
import { PaymentGateway, type CreatePayment, type CreatedPayment } from './payment-gateway';

const CreatedPaymentResponse = z.object({ id: z.string().min(1), checkout_url: z.url() });

/**
 * A provider API in the common shape: `POST <base>/v1/payments` with a bearer key and an
 * `Idempotency-Key` header. Adapt the request and response to your provider's.
 */
export class HttpPaymentGateway extends PaymentGateway {
  private readonly endpoint: URL;

  constructor(
    baseUrl: string,
    private readonly apiKey: string,
  ) {
    super();
    // Relative to the base with a trailing slash, so a path prefix in the base is kept.
    this.endpoint = new URL('v1/payments', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  }

  async createPayment(input: CreatePayment): Promise<CreatedPayment> {
    let res: Response;

    try {
      res = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
          'idempotency-key': input.idempotencyKey,
        },
        body: JSON.stringify({
          amount: input.amountCents,
          currency: input.currency,
          reference: String(input.orderId),
        }),
        // A redirect could send the API key elsewhere: treat it as a failure.
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      // Unreachable, timed out or redirected: the client may retry (same idempotency key).
      throw new ServiceUnavailableException('The payment provider is not available', {
        cause: error,
      });
    }

    const body = res.ok
      ? CreatedPaymentResponse.safeParse(await res.json().catch(() => null))
      : null;

    if (!body?.success) {
      throw new HttpException(502, `The payment provider answered ${res.status}`);
    }

    return { providerPaymentId: body.data.id, checkoutUrl: body.data.checkout_url };
  }
}
