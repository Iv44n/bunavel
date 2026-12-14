import { z } from 'zod';

export const CreateProductDto = z
  .object({
    name: z.string().trim().min(1).max(200),
    sku: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{3,32}$/, 'Letters, digits and dashes, 3 to 32 characters'),
    // Optional, without zod defaults: the schema fills them in on create, and an update that
    // leaves them out must not reset them.
    description: z.string().max(5000).optional(),
    price: z.number().int().min(0).describe('In cents'),
    category: z.string().trim().min(1).max(50),
    tags: z.array(z.string().trim().min(1).max(30)).max(20).optional(),
    stock: z.number().int().min(0).optional(),
  })
  .meta({ id: 'CreateProduct' });

export type CreateProductDto = z.output<typeof CreateProductDto>;

export const UpdateProductDto = CreateProductDto.partial()
  .refine((dto) => Object.values(dto).some((v) => v !== undefined), 'Nothing to update')
  .meta({ id: 'UpdateProduct' });

export type UpdateProductDto = z.output<typeof UpdateProductDto>;

/** A MongoDB ObjectId: 24 hex characters. Anything else is a 400, not a cast error. */
export const ProductParams = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'Invalid id') });

/** The product as the API returns it. */
export const Product = z
  .object({
    id: z.string(),
    name: z.string(),
    sku: z.string(),
    description: z.string(),
    price: z.number().int(),
    category: z.string(),
    tags: z.array(z.string()),
    stock: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Product' });
