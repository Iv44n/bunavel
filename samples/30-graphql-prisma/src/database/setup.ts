// `bun run db:setup`: creates the schema and tables, and seeds two owners and three cats.
import { SQL } from 'bun';
import { databaseConfig } from './database.config';
import { createTables, seed } from './tables';

const { url, schema } = databaseConfig();
const sql = new SQL(url);

await createTables(sql, schema);
await seed(sql, schema);
await sql.close();

console.log(`Created and seeded schema ${schema}`);
