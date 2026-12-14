import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { Owner } from './interfaces/owner.interface';

@Injectable()
export class OwnersRepository {
  private readonly sql = inject(Sql);

  async create(name: string): Promise<Owner> {
    const [owner] = await this.sql<Owner[]>`
      insert into owners (name) values (${name})
      returning id, name, cat_count as "catCount"`;

    return owner!;
  }

  async findOne(id: number): Promise<Owner | undefined> {
    const [owner] = await this.sql<Owner[]>`
      select id, name, cat_count as "catCount" from owners where id = ${id}`;

    return owner;
  }

  /** `db` is the pool by default; pass a sql.begin() handle to run in its transaction. */
  async addCat(id: number, db: Sql = this.sql): Promise<boolean> {
    const result = await db`update owners set cat_count = cat_count + 1 where id = ${id}`;

    return result.count > 0;
  }
}
