import { z } from 'zod';

export const CartItemParams = z.object({ productId: z.coerce.number().int().positive() });

export const SetQuantityDto = z.object({ quantity: z.number().int().min(1).max(20) });
