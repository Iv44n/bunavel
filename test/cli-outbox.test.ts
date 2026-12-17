// `bunavel outbox migrate|status|sql`, on SQLite files (Postgres and MySQL share the code path:
// the outbox's own dialect tests cover their DDL).
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { COMMANDS } from '../packages/cli/src/commands';
import { runCli, tempDir } from './fixtures/cli-harness';

const { dir, cleanup } = tempDir('bunavel-outbox-');

afterAll(cleanup);

const url = (name: string) => `sqlite://${join(dir, name)}`;

describe('bunavel outbox', () => {
  test('status exits 1 before migrate, migrate is repeatable, status exits 0 after', async () => {
    const db = url('a.db');

    // An empty database (status opens it read-only and never creates one).
    await Bun.write(join(dir, 'a.db'), '');
    const before = await runCli(['outbox', 'status', '--url', db], dir);

    expect(before.code).toBe(1);
    expect(before.out).toContain('missing  bunavel_outbox_messages');
    expect(before.out).toContain('schema version 0 of 1');
    expect(before.err).toContain('bunavel outbox migrate');

    const first = await runCli(['outbox', 'migrate', '--url', db], dir);

    expect(first.code).toBe(0);
    expect(first.out).toContain('Applied outbox schema version 1 (sqlite)');

    const again = await runCli(['outbox', 'migrate', '--url', db], dir);

    expect(again.code).toBe(0);
    expect(again.out).toContain('already at schema version 1');

    const after = await runCli(['outbox', 'status', '--url', db], dir);

    expect(after.code).toBe(0);
    expect(after.out).toContain('ok       bunavel_outbox_inbox');
    expect(after.out).toContain('up to date (sqlite)');
  });

  test('custom table names, and DATABASE_URL when --url is not given', async () => {
    const previous = process.env.DATABASE_URL;

    process.env.DATABASE_URL = url('b.db');

    try {
      const names = ['--table', 'events_out', '--inbox-table', 'events_in'];

      expect((await runCli(['outbox', 'migrate', ...names], dir)).code).toBe(0);

      const ok = await runCli(['outbox', 'status', ...names], dir);

      expect(ok.code).toBe(0);
      expect(ok.out).toContain('events_out');
      // The default names were never created there.
      expect((await runCli(['outbox', 'status'], dir)).code).toBe(1);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  test('sql prints the DDL for a dialect and touches no database', async () => {
    const mysql = await runCli(['outbox', 'sql', '--dialect', 'mysql'], dir);

    expect(mysql.code).toBe(0);
    expect(mysql.out).toContain('create table if not exists `bunavel_outbox_messages`');
    expect(mysql.out).toContain('bunavel_outbox_messages_keys');
    expect((await runCli(['outbox', 'sql'], dir)).out).toContain('generated always as identity');
  });

  test('usage mistakes exit 1 with a hint', async () => {
    const typo = await runCli(['outbox', 'migarte'], dir);

    expect(typo.code).toBe(1);
    expect(typo.err).toContain('Did you mean "migrate"?');
    expect((await runCli(['outbox'], dir)).err).toContain('Name an action');
    expect(
      (await runCli(['outbox', 'status', '--dialect', 'mysql', '--url', url('c.db')], dir)).err,
    ).toContain('--dialect is for "sql"');
    expect((await runCli(['outbox', 'migrate', '--url', 'redis://x'], dir)).err).toContain(
      'Unsupported database URL',
    );
  });

  test('a table dropped after migrate is created again; the hint names custom tables', async () => {
    const db = url('d.db');

    expect((await runCli(['outbox', 'migrate', '--url', db], dir)).code).toBe(0);

    const other = await runCli(
      ['outbox', 'migrate', '--url', db, '--inbox-table', 'other_inbox'],
      dir,
    );

    expect(other.code).toBe(0);
    expect(other.out).toContain('Created the missing outbox table other_inbox');
    expect(
      (await runCli(['outbox', 'status', '--url', db, '--inbox-table', 'other_inbox'], dir)).code,
    ).toBe(0);

    const custom = await runCli(['outbox', 'status', '--url', db, '--table', 'x_out'], dir);

    expect(custom.code).toBe(1);
    expect(custom.err).toContain('Run: bunavel outbox migrate --table x_out');
  });

  test('bad table names are usage errors, before any database is opened', async () => {
    for (const argv of [
      ['outbox', 'sql', '--table', 'bad-name'],
      ['outbox', 'sql', '--dialect', 'sqlite', '--table', 'app.t'],
      ['outbox', 'migrate', '--url', url('never.db'), '--table', 'bad-name'],
    ]) {
      const run = await runCli(argv, dir);

      expect(run.code).toBe(1);
      expect(run.err).toMatch(/^table must be/);
      expect(run.err).toContain('Usage: bunavel outbox');
    }

    expect(existsSync(join(dir, 'never.db'))).toBe(false);
  });

  test('status never creates a SQLite file', async () => {
    const run = await runCli(['outbox', 'status', '--url', url('typo.db')], dir);

    expect(run.code).toBe(1);
    expect(run.err).toContain('No SQLite database at that path');
    expect(existsSync(join(dir, 'typo.db'))).toBe(false);
  });

  test("the help's default table names are the outbox's", async () => {
    const { DEFAULT_INBOX_TABLE, DEFAULT_TABLE } =
      await import('../packages/outbox/src/outbox.constants');
    const outbox = COMMANDS.find((c) => c.name === 'outbox')!;

    expect(outbox.options.table!.default).toBe(DEFAULT_TABLE);
    expect(outbox.options['inbox-table']!.default).toBe(DEFAULT_INBOX_TABLE);
  });

  test('no URL at all is an error that never prints a URL', async () => {
    const previous = process.env.DATABASE_URL;

    delete process.env.DATABASE_URL;

    try {
      const run = await runCli(['outbox', 'migrate'], dir);

      expect(run.code).toBe(1);
      expect(run.err).toContain('pass --url or set DATABASE_URL');
    } finally {
      if (previous !== undefined) process.env.DATABASE_URL = previous;
    }
  });
});
