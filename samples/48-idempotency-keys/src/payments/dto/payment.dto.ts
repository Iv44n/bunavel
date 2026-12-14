import { z } from 'zod';

export const CreatePaymentDto = z.object({
  customer: z.string().trim().min(1),
  /** In cents. */
  amount: z.number().int().positive(),
  currency: z.enum(['EUR', 'USD']),
});

export const RefundDto = z.object({ amount: z.number().int().positive() });

export const PaymentIdParams = z.object({ id: z.string().min(1) });

export type CreatePayment = z.output<typeof CreatePaymentDto>;
