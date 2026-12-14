import { beforeAll, describe } from 'bun:test';
import { createDatabase, dropDatabase } from './database';
import { locksSuite } from './locks.suite';

/*
 * Against a real Postgres (TEST_PG_URL). The test creates its own database,
 * sample_49_locks_<pid>, and drops it at the end.
 */
const PG_URL = process.env.TEST_PG_URL;
const DB_NAME = `sample_49_locks_${process.pid}`;

if (!PG_URL) console.warn('Skipping the Postgres lock store e2e tests: TEST_PG_URL is not set');

describe.skipIf(!PG_URL)('two instances, Postgres store (TEST_PG_URL)', () => {
  let databaseUrl = '';

  beforeAll(async () => {
    databaseUrl = await createDatabase(PG_URL!, DB_NAME);
  });

  locksSuite(
    (instanceId) => ({ instanceId, databaseUrl, exportEveryMs: 0 }),
    () => dropDatabase(PG_URL!, DB_NAME),
  );
});
