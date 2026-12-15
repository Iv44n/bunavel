import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';

export interface AuthorRow {
  id: number;
  username: string;
  created_at: Date | null;
  updated_at: Date | null;
}

export interface ChirpRow {
  id: number;
  text: string;
  author_id: number;
  created_at: Date | null;
  updated_at: Date | null;
}

/**
 * The chirper queries, the same statements the other ports run. Every parameterized query is a
 * prepared statement on its connection.
 */
@Injectable()
export class ChirpsRepository {
  private readonly sql = inject(Sql);

  async count(): Promise<number> {
    const [row] = await this.sql<{ aggregate: number }[]>`
      select count(*) as aggregate from chirps`;

    return Number(row?.aggregate ?? 0);
  }

  /** One page, newest first. */
  page(limit: number, offset: number): Promise<ChirpRow[]> {
    return this.sql<ChirpRow[]>`
      select * from chirps order by id desc limit ${limit} offset ${offset}`;
  }

  async find(id: number): Promise<ChirpRow | undefined> {
    const [row] = await this.sql<ChirpRow[]>`select * from chirps where id = ${id} limit 1`;

    return row;
  }

  /** The authors of some chirps, in one query. */
  authors(ids: number[]): Promise<AuthorRow[]> {
    return this.sql<AuthorRow[]>`select * from authors where authors.id in ${this.sql(ids)}`;
  }
}
