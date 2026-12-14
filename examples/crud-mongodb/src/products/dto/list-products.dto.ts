import { z } from 'zod';
import { Product } from './product.dto';

export const SORTS = ['name', '-name', 'price', '-price', 'createdAt', '-createdAt'] as const;

/** Query strings are strings: coerce numbers and booleans, bound them, and give defaults. */
export const ListProductsQuery = z
  .object({
    // Bounded: skipping is linear in MongoDB, so page 1,000,000 would scan the collection.
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sort: z.enum(SORTS).default('-createdAt'),
    q: z
      .string()
      .trim()
      .max(100)
      .optional()
      .transform((q) => q || undefined) // `?q=` searches nothing rather than failing
      .describe('Words in the name'),
    category: z.string().trim().toLowerCase().optional(),
    tag: z.string().trim().optional(),
    minPrice: z.coerce.number().int().min(0).optional(),
    maxPrice: z.coerce.number().int().min(0).optional(),
    inStock: z.stringbool().optional().describe('true: only products with stock'),
  })
  .refine(
    (query) =>
      query.minPrice === undefined ||
      query.maxPrice === undefined ||
      query.minPrice <= query.maxPrice,
    { message: 'minPrice must not exceed maxPrice', path: ['minPrice'] },
  );

export type ListProductsQuery = z.output<typeof ListProductsQuery>;

export const ProductsPage = z
  .object({
    items: z.array(Product),
    total: z.number().int(),
    page: z.number().int(),
    limit: z.number().int(),
    pages: z.number().int(),
  })
  .meta({ id: 'ProductsPage' });
