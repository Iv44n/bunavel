import { z } from 'zod';

export const PlaceOrderSchema = z.object({
  item: z.string().trim().min(1).max(50),
  quantity: z.number().int().min(1).max(10),
  amount: z.number().int().positive(),
  card: z.enum(['ok', 'flaky', 'declined']).default('ok'),
});

export type PlaceOrderDto = z.output<typeof PlaceOrderSchema>;

export const ApprovalSchema = z.object({ approved: z.boolean() });
