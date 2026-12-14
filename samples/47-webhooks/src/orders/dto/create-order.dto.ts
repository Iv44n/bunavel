import { z } from 'zod';

export const CreateOrderSchema = z.object({
  /** The partner who placed the order: the webhooks' tenant. */
  partnerId: z.string().trim().min(1).max(64),
  item: z.string().trim().min(1).max(100),
});

export type CreateOrderDto = z.output<typeof CreateOrderSchema>;
