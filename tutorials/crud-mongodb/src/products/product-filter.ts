import type { QueryFilter, SortOrder } from 'mongoose';
import type { ListProductsQuery } from './dto/list-products.dto';
import type { Product } from './schemas/product.schema';

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Turns the validated query string into a MongoDB filter. Pure, so it is unit-tested alone. */
export function productFilter(query: ListProductsQuery): QueryFilter<Product> {
  const filter: QueryFilter<Product> = {};

  if (query.category) filter.category = query.category;

  if (query.tag) filter.tags = query.tag;

  // User input in a regex: escape it, or `.*` would match everything (and worse).
  if (query.q) filter.name = { $regex: escapeRegExp(query.q), $options: 'i' };

  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    filter.price = {
      ...(query.minPrice !== undefined && { $gte: query.minPrice }),
      ...(query.maxPrice !== undefined && { $lte: query.maxPrice }),
    };
  }

  if (query.inStock !== undefined) filter.stock = query.inStock ? { $gt: 0 } : 0;

  return filter;
}

/** `-price` is price descending. `_id` breaks ties (in the same direction), so pages never overlap. */
export function productSort(sort: ListProductsQuery['sort']): Record<string, SortOrder> {
  const descending = sort.startsWith('-');
  const order = descending ? -1 : 1;

  return { [descending ? sort.slice(1) : sort]: order, _id: order };
}
