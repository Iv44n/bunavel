import { z } from 'zod';

/** The data of the payment events the app acts on. */
export const PaymentEventData = z.object({
  paymentId: z.string().min(1),
  amount: z.number().int().min(0),
  currency: z.string().length(3),
});

/**
 * A webhook body from the provider. Providers send many event types; the ones listed here
 * change something, and any other type is acknowledged and ignored.
 */
export const PaymentEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('payment.succeeded'), data: PaymentEventData }),
  z.object({ type: z.literal('payment.failed'), data: PaymentEventData }),
]);

export const StartPaymentParams = z.object({ id: z.coerce.number().int().positive() });

export type PaymentEvent = z.output<typeof PaymentEvent>;
