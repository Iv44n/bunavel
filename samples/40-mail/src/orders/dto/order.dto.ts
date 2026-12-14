import { z } from 'zod';

export const CreateOrderDto = z.object({
  email: z.email(),
  item: z.string().min(1).max(200),
  total: z.number().positive(),
});

export type CreateOrder = z.output<typeof CreateOrderDto>;
