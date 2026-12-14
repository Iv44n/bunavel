import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../database/db';
import { cats, type Cat } from '../database/schema';
import type { CreateCat, UpdateCat } from './dto/cat.dto';

@Injectable()
export class CatsRepository {
  // Inside a @Transactional() call the injected database runs in its transaction; elsewhere it
  // runs on the pool.
  @InjectDrizzle() private readonly db!: Db;

  // async: a Drizzle builder runs again on every then(), so each method awaits its query once
  // and callers get a plain promise.
  async findAll(): Promise<Cat[]> {
    return this.db.select().from(cats).orderBy(asc(cats.id));
  }

  async findOne(id: number): Promise<Cat | undefined> {
    return this.db.query.cats.findFirst({ where: eq(cats.id, id) });
  }

  async create(input: CreateCat): Promise<Cat> {
    const [cat] = await this.db.insert(cats).values(input).returning();

    return cat!;
  }

  async update(id: number, input: UpdateCat): Promise<Cat | undefined> {
    if (Object.keys(input).length === 0) return this.findOne(id);

    const [cat] = await this.db.update(cats).set(input).where(eq(cats.id, id)).returning();

    return cat;
  }

  async remove(id: number): Promise<boolean> {
    const deleted = await this.db.delete(cats).where(eq(cats.id, id)).returning({ id: cats.id });

    return deleted.length > 0;
  }

  async setOwner(id: number, ownerId: number): Promise<Cat | undefined> {
    const [cat] = await this.db.update(cats).set({ ownerId }).where(eq(cats.id, id)).returning();

    return cat;
  }
}
