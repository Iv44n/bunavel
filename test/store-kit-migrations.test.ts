import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import {
  isDuplicateSchemaObject,
  MigrationRunner,
  type MigrationPlan,
} from '../packages/store-kit/src';

/*
 * The versioned migration runner on SQLite: which steps a run applies, the version rows it
 * writes, its lock, and the script it prints for migration tools.
 */
const clients: SQL[] = [];

afterEach(async () => {
  while (clients.length) await clients.pop()!.close();
});

const open = () => {
  const sql = new SQL(':memory:');

  clients.push(sql);

  return sql;
};

const TABLE_SQL =
  'create table if not exists "kit_migrations" (version integer not null primary key, applied_at integer not null)';
const STEPS = [
  { version: 1, statements: ['create table "kit_a" (id integer primary key)'] },
  { version: 2, statements: ['create table "kit_b" (id integer primary key)'] },
  { version: 3, statements: ['create index "kit_b_idx" on "kit_b" (id)'] },
];

const runner = (plan: Partial<MigrationPlan> = {}) =>
  new MigrationRunner({
    dialect: 'sqlite',
    table: 'kit_migrations',
    tableSql: TABLE_SQL,
    steps: STEPS,
    ...plan,
  });

const versions = async (sql: SQL) =>
  (await sql<Array<{ version: number }>>`select version from kit_migrations order by version`).map(
    (r) => Number(r.version),
  );

const tables = async (sql: SQL) =>
  (
    await sql<
      Array<{ name: string }>
    >`select name from sqlite_master where name like 'kit_%' and name != 'kit_migrations' order by name`
  ).map((r) => r.name);

/** A database at versions 1 and 3 with no row for 2 (a hand-edited table, a skipped step). */
const withGap = async (sql: SQL) => {
  await sql.unsafe(TABLE_SQL);
  await sql.unsafe('create table "kit_a" (id integer primary key)');
  await sql.unsafe('create table "kit_c" (id integer primary key)');
  await sql`insert into kit_migrations (version, applied_at) values (1, 0), (3, 0)`;
};

describe("MigrationRunner, 'unrecorded' (the default)", () => {
  for (const lock of [undefined, { postgres: 'kit:migrate', mysql: 'kit_migrate' }])
    test(`applies every step once, ${lock ? 'under' : 'without'} a lock`, async () => {
      const sql = open();
      const r = runner({ lock });
      const before = Date.now();

      expect(await r.run(sql)).toEqual([1, 2, 3]);
      expect(await versions(sql)).toEqual([1, 2, 3]);
      expect(await tables(sql)).toEqual(['kit_a', 'kit_b', 'kit_b_idx']);

      const [row] = await sql<
        Array<{ at: number }>
      >`select min(applied_at) as at from kit_migrations`;

      expect(Number(row!.at)).toBeGreaterThanOrEqual(before);
      // Nothing left: a second run applies nothing and changes nothing.
      expect(await r.run(sql)).toEqual([]);
      expect(await versions(sql)).toEqual([1, 2, 3]);
    });

  test('applies a step with no version row below the highest one', async () => {
    const sql = open();

    await withGap(sql);
    expect(await runner().run(sql)).toEqual([2]);
    expect(await versions(sql)).toEqual([1, 2, 3]);
  });

  test('under a lock, a failed step rolls back with the run on SQLite', async () => {
    const sql = open();
    const broken = [...STEPS.slice(0, 1), { version: 2, statements: ['create tabel nope'] }];

    await expect(
      runner({ lock: { postgres: 'x', mysql: 'x' }, steps: broken }).run(sql),
    ).rejects.toThrow();
    expect(await tables(sql)).toEqual([]);
    expect(await runner({ steps: broken }).version(sql)).toBe(0);
  });

  test('without a lock, the steps before a failed one stay applied', async () => {
    const sql = open();
    const broken = [...STEPS.slice(0, 1), { version: 2, statements: ['create tabel nope'] }];

    await expect(runner({ steps: broken }).run(sql)).rejects.toThrow();
    expect(await versions(sql)).toEqual([1]);
  });

  test('skip treats an error as applied; statementError maps the rest', async () => {
    const sql = open();
    const twice = [
      STEPS[0]!,
      { version: 2, statements: ['create table "kit_a" (id integer primary key)'] },
    ];

    expect(
      await runner({ steps: twice, skip: (e) => /already exists/.test(String(e)) }).run(sql),
    ).toEqual([1, 2]);

    const other = open();
    const failed = await runner({
      steps: twice,
      statementError: (e) => new RangeError(`mapped: ${(e as Error).message}`),
    })
      .run(other)
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(RangeError);
    expect((failed as Error).message).toStartWith('mapped: ');
    expect(isDuplicateSchemaObject({ errno: 1061 })).toBe(true);
    expect(isDuplicateSchemaObject({ errno: 1060 })).toBe(true);
    expect(isDuplicateSchemaObject({ errno: 1062 })).toBe(false);
  });

  test('retry runs a failing statement up to 5 times, asking each time', async () => {
    const sql = open();
    let asked = 0;
    const result = await runner({
      steps: [{ version: 1, statements: ['create tabel nope'] }],
      retry: () => ++asked > 0,
    })
      .run(sql)
      .catch((error: unknown) => error);

    expect(result).toBeInstanceOf(Error);
    expect(asked).toBe(4);
  });

  test('appliedAtSql writes applied_at from SQL', async () => {
    const sql = open();

    await runner({ appliedAtSql: '41 + 1' }).run(sql);
    expect(
      (await sql<Array<{ at: number }>>`select applied_at as at from kit_migrations`).map((r) =>
        Number(r.at),
      ),
    ).toEqual([42, 42, 42]);
  });
});

describe("MigrationRunner, 'after-latest'", () => {
  test('applies only the steps after the highest version recorded', async () => {
    const sql = open();

    await withGap(sql);
    expect(await runner({ pending: 'after-latest' }).run(sql)).toEqual([]);
    expect(await versions(sql)).toEqual([1, 3]);

    const fresh = open();

    expect(await runner({ pending: 'after-latest' }).run(fresh)).toEqual([1, 2, 3]);

    const behind = open();

    await behind.unsafe(TABLE_SQL);
    await behind.unsafe('create table "kit_a" (id integer primary key)');
    await behind`insert into kit_migrations (version, applied_at) values (1, 0)`;
    expect(await runner({ pending: 'after-latest' }).run(behind)).toEqual([2, 3]);
  });

  test('a plan whose first step creates the versions table', async () => {
    const sql = open();
    const r = runner({
      tableSql: undefined,
      pending: 'after-latest',
      versionErrors: 'any',
      steps: [{ version: 1, statements: [TABLE_SQL, ...STEPS[0]!.statements] }, STEPS[1]!],
    });

    expect(await r.version(sql)).toBe(0);
    expect(await r.run(sql)).toEqual([1, 2]);
    expect(await r.version(sql)).toBe(2);
    expect(r.latest).toBe(2);
  });
});

describe('MigrationRunner versions', () => {
  test('version() reads a missing table as 0; readVersion() throws', async () => {
    const sql = open();
    const r = runner();

    expect(await r.version(sql)).toBe(0);
    await expect(r.readVersion(sql)).rejects.toThrow(/no such table/);
    await r.run(sql);
    expect(await r.readVersion(sql)).toBe(3);
    expect(r.latest).toBe(3);
    expect(new MigrationRunner({ dialect: 'sqlite', table: 't', steps: [] }).latest).toBe(0);
  });

  test("versionErrors 'missing-table' throws other errors; 'any' reads them as 0", async () => {
    const sql = open();

    await sql.unsafe('create table "kit_migrations" (other integer)');
    await expect(runner().version(sql)).rejects.toThrow(/no such column/);
    expect(await runner({ versionErrors: 'any' }).version(sql)).toBe(0);
  });
});

describe('MigrationRunner.script()', () => {
  const plan = (dialect: MigrationPlan['dialect']) =>
    runner({ dialect, table: 'app.kit_migrations', steps: STEPS.slice(0, 2) });

  test('every statement ending in ;, each step followed by its version row', () => {
    expect(plan('postgres').script()).toBe(
      [
        `${TABLE_SQL};`,
        'create table "kit_a" (id integer primary key);',
        'insert into "app"."kit_migrations" (version, applied_at) values (1, 0) on conflict (version) do nothing;',
        'create table "kit_b" (id integer primary key);',
        'insert into "app"."kit_migrations" (version, applied_at) values (2, 0) on conflict (version) do nothing;',
      ].join('\n'),
    );
    expect(plan('mysql').script({ from: 1, appliedAt: 'now()' })).toBe(
      [
        'create table "kit_b" (id integer primary key);',
        'insert ignore into `app`.`kit_migrations` (version, applied_at) values (2, now());',
      ].join('\n'),
    );
    expect(plan('sqlite').script({ from: 1, conflict: 'any' })).toEndWith(
      'values (2, 0) on conflict do nothing;',
    );
    expect(plan('sqlite').script({ from: 2 })).toBe('');
  });

  test('a script applied to an empty database leaves it at the latest version', async () => {
    const sql = open();

    await sql.unsafe(runner().script());
    expect(await versions(sql)).toEqual([1, 2, 3]);
    expect(await runner().run(sql)).toEqual([]);
  });
});
