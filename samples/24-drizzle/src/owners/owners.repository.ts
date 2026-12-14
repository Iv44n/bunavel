import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { owners, type Owner } from '../database/schema';

@Injectable()
export class OwnersRepository {
  // The transaction in progress inside a @Transactional() call, and the database everywhere else.
  @InjectDrizzle() private readonly db!: Db;

  // async: a Drizzle builder runs again on every then(), so each method awaits its query once
  // and callers get a plain promise.
  async create(name: string): Promise<Owner> {
    const [owner] = await this.db.insert(owners).values({ name }).returning();

    return owner!;
  }

  async findOne(id: number): Promise<Owner | undefined> {
    return this.db.query.owners.findFirst({ where: eq(owners.id, id) });
  }

  async addCat(id: number): Promise<boolean> {
    const updated = await this.db
      .update(owners)
      .set({ catCount: sql`${owners.catCount} + 1` })
      .where(eq(owners.id, id))
      .returning({ id: owners.id });

    return updated.length > 0;
  }
}
