import { z } from 'zod';

const Card = z.object({
  method: z.literal('card'),
  cardNumber: z.string().regex(/^\d{16}$/, { error: 'Card number must be 16 digits' }),
  expiry: z.string().regex(/^(0[1-9]|1[0-2])\/\d{2}$/, { error: 'Expiry must be MM/YY' }),
});

const BankTransfer = z.object({
  method: z.literal('bank_transfer'),
  iban: z.string().min(15).max(34),
});

/** A discriminated union: `method` picks the shape, and Ctx narrows on it. */
export const CreatePaymentDto = z.object({
  amount: z.number().positive().multipleOf(0.01),
  currency: z.enum(['EUR', 'USD', 'GBP']),
  source: z.discriminatedUnion('method', [Card, BankTransfer]),
});

export type CreatePaymentDto = z.output<typeof CreatePaymentDto>;
