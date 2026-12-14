import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { CreateNoteDto, ListNotesQuery, UpdateNoteDto } from './dto/note.dto';
import type { Note, NotesPage } from './interfaces/note.interface';

/** Notes in Postgres. Every query is scoped to its owner: another user's note doesn't exist. */
@Injectable()
export class NotesService {
  private readonly sql = inject(Sql);
  private readonly columns = this.sql`
    id, title, body, created_at as "createdAt", updated_at as "updatedAt"`;

  async list(userId: string, { q, limit, offset }: ListNotesQuery): Promise<NotesPage> {
    // `%` and `_` are wildcards in ilike: escape them so they match themselves.
    const pattern = q && `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const search = pattern
      ? this.sql`and (title ilike ${pattern} or body ilike ${pattern})`
      : this.sql``;
    const [items, [count]] = await Promise.all([
      this.sql<Note[]>`
        select ${this.columns} from notes where user_id = ${userId} ${search}
        order by created_at desc, id limit ${limit} offset ${offset}`,
      this.sql<{ total: number }[]>`
        select count(*)::int as total from notes where user_id = ${userId} ${search}`,
    ]);

    return { items, total: count?.total ?? 0, limit, offset };
  }

  async create(userId: string, dto: CreateNoteDto): Promise<Note> {
    const [note] = await this.sql<Note[]>`
      insert into notes ${this.sql({ user_id: userId, ...dto })} returning ${this.columns}`;

    return note!;
  }

  async findOne(userId: string, id: string): Promise<Note | undefined> {
    const [note] = await this.sql<Note[]>`
      select ${this.columns} from notes where id = ${id} and user_id = ${userId}`;

    return note;
  }

  async update(userId: string, id: string, dto: UpdateNoteDto): Promise<Note | undefined> {
    const changes = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined));
    const [note] = await this.sql<Note[]>`
      update notes set ${this.sql(changes)}, updated_at = now()
      where id = ${id} and user_id = ${userId} returning ${this.columns}`;

    return note;
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const deleted = await this.sql`delete from notes where id = ${id} and user_id = ${userId}`;

    return deleted.count > 0;
  }
}
