import { Injectable } from 'bunavel';
import { DrizzleTransactionHost, InjectTransactionHost } from 'bunavel/drizzle';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { owners, type Owner } from '../database/schema';

@Injectable()
export class OwnersRepository {
  // host.tx is the transaction in progress inside one, and the database everywhere else.
  @InjectTransactionHost() private readonly host!: DrizzleTransactionHost<Db>;

  async create(name: string): Promise<Owner> {
    const [owner] = await this.host.tx.insert(owners).values({ name }).returning();

    return owner!;
  }

  async findOne(id: number): Promise<Owner | undefined> {
    return this.host.tx.query.owners.findFirst({ where: eq(owners.id, id) });
  }

  async addCat(id: number): Promise<boolean> {
    const updated = await this.host.tx
      .update(owners)
      .set({ catCount: sql`${owners.catCount} + 1` })
      .where(eq(owners.id, id))
      .returning({ id: owners.id });

    return updated.length > 0;
  }
}
