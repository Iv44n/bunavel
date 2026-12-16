import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { outboxSchemaSql } from 'bunavel/outbox';

/** The SQL statements of a migration or DDL text, without comments and whitespace. */
const statements = (sql: string) =>
  sql
    .split('\n')
    .filter((line) => !line.startsWith('--'))
    .join('\n')
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

describe('the outbox migration', () => {
  test("drizzle/<timestamp>_outbox holds the outbox's current tables", async () => {
    const migration = await Bun.file(
      join(import.meta.dir, '../drizzle/20261214173729_outbox/migration.sql'),
    ).text();

    // A tripwire for bunavel upgrades that change the tables. When it fails, write a new custom
    // migration with the difference (never edit this one: databases have already run it), then
    // compare against this one plus that migration here.
    expect(statements(migration)).toEqual(statements(outboxSchemaSql('postgres')));
  });
});
