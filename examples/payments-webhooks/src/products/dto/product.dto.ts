import { z } from 'zod';

/** Prices are integer cents: 1999 is $19.99. A float can't sneak in through the API. */
const priceCents = z.number().int().min(0).max(1_000_000);

export const CreateProductDto = z.object({
  sku: z.string().regex(/^[A-Z0-9-]{3,32}$/),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).default(''),
  priceCents,
  stock: z.number().int().min(0).max(1_000_000).default(0),
});

export const UpdateProductDto = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().max(2000),
    priceCents,
    active: z.boolean(),
  })
  .partial();

/** A stock change: positive when goods arrive, negative for a write-off. */
export const AdjustStockDto = z.object({ delta: z.number().int().min(-1_000_000).max(1_000_000) });

export const ProductIdParams = z.object({ id: z.coerce.number().int().positive() });

export type CreateProduct = z.output<typeof CreateProductDto>;
export type UpdateProduct = z.output<typeof UpdateProductDto>;
