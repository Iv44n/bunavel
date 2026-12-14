import { describe, expect, test } from 'bun:test';
import { ListProductsQuery } from '../src/products/dto/list-products.dto';
import { productFilter, productSort } from '../src/products/product-filter';

// No database: the query string is parsed by the route's schema, then turned into a filter.
const parse = (query: Record<string, string>) => ListProductsQuery.parse(query);

describe('ListProductsQuery', () => {
  test('defaults and coercion', () => {
    expect(parse({})).toEqual({ page: 1, limit: 20, sort: '-createdAt', q: undefined });
    expect(parse({ page: '3', limit: '5', inStock: 'false' })).toMatchObject({
      page: 3,
      limit: 5,
      inStock: false,
    });
  });

  test('refuses out-of-range values', () => {
    expect(() => parse({ limit: '500' })).toThrow();
    expect(() => parse({ page: '0' })).toThrow();
    expect(() => parse({ page: '1001' })).toThrow();
    expect(() => parse({ q: 'x'.repeat(101) })).toThrow();
    expect(() => parse({ sort: 'stock' })).toThrow();
    expect(() => parse({ minPrice: '500', maxPrice: '100' })).toThrow('minPrice must not exceed');
  });
});

describe('productFilter', () => {
  test('no query (or an empty q), no filter', () => {
    expect(productFilter(parse({}))).toEqual({});
    expect(productFilter(parse({ q: '  ' }))).toEqual({});
  });

  test('combines every filter', () => {
    const filter = productFilter(
      parse({
        category: 'Audio',
        tag: 'wireless',
        minPrice: '1000',
        maxPrice: '5000',
        inStock: 'true',
      }),
    );

    expect(filter).toEqual({
      category: 'audio',
      tags: 'wireless',
      price: { $gte: 1000, $lte: 5000 },
      stock: { $gt: 0 },
    });
  });

  test('escapes the search text', () => {
    expect(productFilter(parse({ q: 'USB-C (2m).*' }))).toEqual({
      name: { $regex: 'USB-C \\(2m\\)\\.\\*', $options: 'i' },
    });
  });

  test('one price bound, out of stock', () => {
    expect(productFilter(parse({ maxPrice: '999', inStock: 'false' }))).toEqual({
      price: { $lte: 999 },
      stock: 0,
    });
  });
});

describe('productSort', () => {
  test('a leading dash sorts descending; _id breaks ties the same way', () => {
    expect(productSort('-price')).toEqual({ price: -1, _id: -1 });
    expect(productSort('name')).toEqual({ name: 1, _id: 1 });
  });
});
