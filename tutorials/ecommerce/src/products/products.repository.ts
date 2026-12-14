import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, eq, gte, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { products } from '../database/schema';
import type { CreateProduct, UpdateProduct } from './dto/product.dto';
import type { Product } from './interfaces/product.interface';

/** The columns a `Product` is made of (everything but `created_at`). */
const product = {
  id: products.id,
  sku: products.sku,
  name: products.name,
  description: products.description,
  priceCents: products.priceCents,
  stock: products.stock,
  active: products.active,
};

@Injectable()
export class ProductsRepository {
  @InjectDrizzle() private readonly db!: Db;

  async findAll(includeInactive: boolean): Promise<Product[]> {
    return this.db
      .select(product)
      .from(products)
      .where(includeInactive ? undefined : eq(products.active, true))
      .orderBy(products.id);
  }

  async findOne(id: number): Promise<Product | undefined> {
    const [found] = await this.db.select(product).from(products).where(eq(products.id, id));

    return found;
  }

  /** Creates the product; resolves undefined when the SKU is taken. */
  async create(input: CreateProduct): Promise<Product | undefined> {
    const [created] = await this.db
      .insert(products)
      .values(input)
      .onConflictDoNothing({ target: products.sku })
      .returning(product);

    return created;
  }

  /** Changes the fields given (Drizzle leaves out the undefined ones). */
  async update(id: number, input: UpdateProduct): Promise<Product | undefined> {
    if (Object.values(input).every((value) => value === undefined)) return this.findOne(id);

    const [updated] = await this.db
      .update(products)
      .set(input)
      .where(eq(products.id, id))
      .returning(product);

    return updated;
  }

  /**
   * One atomic statement: two adjustments at once both apply, and the `where` refuses one
   * that would take the stock below zero (no row comes back).
   */
  async adjustStock(id: number, delta: number): Promise<Product | undefined> {
    const [updated] = await this.db
      .update(products)
      .set({ stock: sql`${products.stock} + ${delta}` })
      .where(and(eq(products.id, id), gte(sql`${products.stock} + ${delta}`, 0)))
      .returning(product);

    return updated;
  }
}
