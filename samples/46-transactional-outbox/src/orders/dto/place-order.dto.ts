import { z } from 'zod';

export const PlaceOrderDto = z.object({
  email: z.email(),
  item: z.enum(['book', 'mug']),
  quantity: z.number().int().positive(),
});

export const OrderIdParams = z.object({ id: z.string().min(1) });

export type PlaceOrder = z.output<typeof PlaceOrderDto>;
