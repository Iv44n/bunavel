import { Injectable } from 'bunavel';
import { DrizzleTransactionHost, InjectTransactionHost } from 'bunavel/drizzle';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../database/db';
import { cats, type Cat } from '../database/schema';
import type { CreateCat, UpdateCat } from './dto/cat.dto';

@Injectable()
export class CatsRepository {
  @InjectTransactionHost() private readonly host!: DrizzleTransactionHost<Db>;

  // async: Drizzle's query builders are thenables, not promises. An async method resolves the
  // builder it returns, so callers get a real promise rather than the builder.
  async findAll(): Promise<Cat[]> {
    return this.host.tx.select().from(cats).orderBy(asc(cats.id));
  }

  async findOne(id: number): Promise<Cat | undefined> {
    return this.host.tx.query.cats.findFirst({ where: eq(cats.id, id) });
  }

  async create(input: CreateCat): Promise<Cat> {
    const [cat] = await this.host.tx.insert(cats).values(input).returning();

    return cat!;
  }

  async update(id: number, input: UpdateCat): Promise<Cat | undefined> {
    if (Object.keys(input).length === 0) return this.findOne(id);

    const [cat] = await this.host.tx.update(cats).set(input).where(eq(cats.id, id)).returning();

    return cat;
  }

  async remove(id: number): Promise<boolean> {
    const deleted = await this.host.tx
      .delete(cats)
      .where(eq(cats.id, id))
      .returning({ id: cats.id });

    return deleted.length > 0;
  }

  async setOwner(id: number, ownerId: number): Promise<Cat | undefined> {
    const [cat] = await this.host.tx
      .update(cats)
      .set({ ownerId })
      .where(eq(cats.id, id))
      .returning();

    return cat;
  }
}
