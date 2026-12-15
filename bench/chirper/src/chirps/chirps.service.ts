import { Injectable, inject } from 'bunavel';
import { ChirpsRepository, type AuthorRow, type ChirpRow } from './chirps.repository';
import { paginate, type PageJson } from './paginator';

export const PER_PAGE = 50;

export interface AuthorJson {
  id: number;
  username: string;
  created_at: string | null;
  updated_at: string | null;
}

export interface ChirpJson {
  id: number;
  text: string;
  author_id: number;
  created_at: string | null;
  updated_at: string | null;
  author: AuthorJson | null;
}

/** RFC 3339 in UTC, whole seconds: `2026-01-01T00:00:00Z`. */
function timestamp(value: Date | null): string | null {
  return value === null ? null : `${value.toISOString().slice(0, 19)}Z`;
}

function authorJson(row: AuthorRow): AuthorJson {
  return {
    id: row.id,
    username: row.username,
    created_at: timestamp(row.created_at),
    updated_at: timestamp(row.updated_at),
  };
}

function chirpJson(row: ChirpRow, author: AuthorJson | null): ChirpJson {
  return {
    id: row.id,
    text: row.text,
    author_id: row.author_id,
    created_at: timestamp(row.created_at),
    updated_at: timestamp(row.updated_at),
    author,
  };
}

@Injectable()
export class ChirpsService {
  private readonly chirps = inject(ChirpsRepository);

  /** A feed page with each chirp's author: a count, the page, and one query for the authors. */
  async feed(page: number, path: string): Promise<PageJson<ChirpJson>> {
    const total = await this.chirps.count();
    const rows = total > 0 ? await this.chirps.page(PER_PAGE, (page - 1) * PER_PAGE) : [];

    return paginate(await this.withAuthors(rows), total, PER_PAGE, page, path);
  }

  /** One chirp with its author, or undefined. */
  async find(id: number): Promise<ChirpJson | undefined> {
    const row = await this.chirps.find(id);

    if (!row) return undefined;

    const [chirp] = await this.withAuthors([row]);

    return chirp;
  }

  private async withAuthors(rows: ChirpRow[]): Promise<ChirpJson[]> {
    if (rows.length === 0) return [];

    const ids = [...new Set(rows.map((r) => r.author_id))];
    const authors = new Map<number, AuthorJson>();

    for (const row of await this.chirps.authors(ids)) authors.set(row.id, authorJson(row));

    return rows.map((row) => chirpJson(row, authors.get(row.author_id) ?? null));
  }
}
