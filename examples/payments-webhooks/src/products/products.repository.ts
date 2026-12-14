import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { CreateProduct, UpdateProduct } from './dto/product.dto';
import type { Product } from './interfaces/product.interface';

@Injectable()
export class ProductsRepository {
  private readonly sql = inject(Sql);

  findAll(includeInactive: boolean): Promise<Product[]> {
    return this.sql<Product[]>`
      select id, sku, name, description, price_cents as "priceCents", stock, active
      from products
      where active or ${includeInactive}
      order by id`;
  }

  async findOne(id: number): Promise<Product | undefined> {
    const [product] = await this.sql<Product[]>`
      select id, sku, name, description, price_cents as "priceCents", stock, active
      from products where id = ${id}`;

    return product;
  }

  async create(input: CreateProduct): Promise<Product> {
    const [product] = await this.sql<Product[]>`
      insert into products (sku, name, description, price_cents, stock)
      values (${input.sku}, ${input.name}, ${input.description}, ${input.priceCents}, ${input.stock})
      returning id, sku, name, description, price_cents as "priceCents", stock, active`;

    return product!;
  }

  async update(id: number, input: UpdateProduct): Promise<Product | undefined> {
    const [product] = await this.sql<Product[]>`
      update products set
        name = coalesce(${input.name ?? null}, name),
        description = coalesce(${input.description ?? null}, description),
        price_cents = coalesce(${input.priceCents ?? null}, price_cents),
        active = coalesce(${input.active ?? null}, active)
      where id = ${id}
      returning id, sku, name, description, price_cents as "priceCents", stock, active`;

    return product;
  }

  /**
   * One atomic statement: two adjustments at once both apply, and the `where` refuses one
   * that would take the stock below zero (no row comes back).
   */
  async adjustStock(id: number, delta: number): Promise<Product | undefined> {
    const [product] = await this.sql<Product[]>`
      update products set stock = stock + ${delta}
      where id = ${id} and stock + ${delta} >= 0
      returning id, sku, name, description, price_cents as "priceCents", stock, active`;

    return product;
  }
}
