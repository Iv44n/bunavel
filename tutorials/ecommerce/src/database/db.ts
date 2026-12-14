import type { BunSQLDatabase } from 'drizzle-orm/bun-sql';
import * as schema from './schema';

export const dbSchema = schema;

/** The database's type, given once and used wherever it is injected. */
export type Db = BunSQLDatabase<typeof schema>;
