import { afterAll, beforeAll, describe } from 'bun:test';
import { SQL } from 'bun';
import { shopSuite } from './shop-suite';

const PG_URL = process.env.TEST_PG_URL;
// Per run, so parallel runs on a shared server don't collide.
const DATABASE = `sample_47_webhooks_${process.pid}`;

if (!PG_URL) console.warn('Skipping the Postgres webhook tests: TEST_PG_URL is not set');

describe.skipIf(!PG_URL)('on Postgres', () => {
  let admin: SQL;
  let url: string;

  // A database of its own, dropped afterwards.
  beforeAll(async () => {
    admin = new SQL(PG_URL!);
    await admin.unsafe(`drop database if exists ${DATABASE} with (force)`);
    await admin.unsafe(`create database ${DATABASE}`);

    const parsed = new URL(PG_URL!);

    parsed.pathname = `/${DATABASE}`;
    url = parsed.href;
  });

  afterAll(async () => {
    await admin.unsafe(`drop database if exists ${DATABASE} with (force)`);
    await admin.close();
  });

  shopSuite('Postgres', () => url);
});
