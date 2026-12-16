import { defineRelations } from 'drizzle-orm';
import type { BunSQLDatabase } from 'drizzle-orm/bun-sql/postgres';
import * as schema from './schema';

/** drizzle-orm v1's relational queries (`db.query`) read the tables from `relations`. */
export const relations = defineRelations(schema);

/** The database's type, given once and used wherever it is injected. */
export type Db = BunSQLDatabase<typeof relations>;
