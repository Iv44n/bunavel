import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { CreateCat, UpdateCat } from './dto/cat.dto';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsRepository {
  private readonly sql = inject(Sql);

  findAll(): Promise<Cat[]> {
    return this.sql<Cat[]>`select id, name, age, owner_id as "ownerId" from cats order by id`;
  }

  async findOne(id: number, db: Sql = this.sql): Promise<Cat | undefined> {
    const [cat] = await db<Cat[]>`
      select id, name, age, owner_id as "ownerId" from cats where id = ${id}`;

    return cat;
  }

  async create(input: CreateCat): Promise<Cat> {
    // sql(object) expands to the column list and the values.
    const [cat] = await this.sql<Cat[]>`
      insert into cats ${this.sql(input, 'name', 'age')}
      returning id, name, age, owner_id as "ownerId"`;

    return cat!;
  }

  async update(id: number, input: UpdateCat): Promise<Cat | undefined> {
    const [cat] = await this.sql<Cat[]>`
      update cats
      set name = coalesce(${input.name ?? null}, name), age = coalesce(${input.age ?? null}, age)
      where id = ${id}
      returning id, name, age, owner_id as "ownerId"`;

    return cat;
  }

  async remove(id: number): Promise<boolean> {
    const result = await this.sql`delete from cats where id = ${id}`;

    return result.count > 0;
  }

  async setOwner(id: number, ownerId: number, db: Sql = this.sql): Promise<boolean> {
    const result = await db`update cats set owner_id = ${ownerId} where id = ${id}`;

    return result.count > 0;
  }
}
