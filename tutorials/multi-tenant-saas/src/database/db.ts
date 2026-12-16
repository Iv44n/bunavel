import { defineRelations } from 'drizzle-orm';
import type { BunSQLDatabase } from 'drizzle-orm/bun-sql/postgres';
import * as schema from './schema';

/** The tables, for `db.query` (drizzle-orm v1 reads them from `relations`). */
export const relations = defineRelations(schema);

/** The database's type, given once and used wherever it is injected. */
export type Db = BunSQLDatabase<typeof relations>;
