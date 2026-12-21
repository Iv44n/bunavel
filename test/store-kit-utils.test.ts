import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import {
  affectedRows,
  detectDialect,
  ensureBusyTimeout,
  epochMsSql,
  isBunTransaction,
  isCreateRace,
  isMissingTable,
  isSqlDialect,
  outsideAppTransactions,
  prefixedTable,
  quoteIdentifier,
  ReadyOnce,
  siblingTable,
  splitTableName,
  versionRowSql,
} from '../packages/store-kit/src';

/* The store kit's helpers: dialects, names, readiness, rows and transactions. */
const clients: SQL[] = [];

afterEach(async () => {
  while (clients.length) await clients.pop()!.close();
});

const open = () => {
  const sql = new SQL(':memory:');

  clients.push(sql);

  return sql;
};

/** A client that names `adapter` (or none), without connecting. */
const client = (adapter?: string) =>
  (adapter === undefined ? {} : { options: { adapter } }) as unknown as SQL;

describe('detectDialect', () => {
  const unsupported = (adapter: string) => new TypeError(`kit: unsupported "${adapter}"`);

  test('reads the adapter; MariaDB speaks mysql, none is Postgres', () => {
    expect(detectDialect(open(), unsupported)).toBe('sqlite');
    expect(detectDialect(client('postgres'), unsupported)).toBe('postgres');
    expect(detectDialect(client('mysql'), unsupported)).toBe('mysql');
    expect(detectDialect(client('mariadb'), unsupported)).toBe('mysql');
    expect(detectDialect(client(), unsupported)).toBe('postgres');
  });

  test('throws the caller’s error for any other adapter', () => {
    expect(() => detectDialect(client('oracle'), unsupported)).toThrow(
      new TypeError('kit: unsupported "oracle"'),
    );
    expect(() => detectDialect(client('constructor'), unsupported)).toThrow(TypeError);
    expect(isSqlDialect('sqlite')).toBe(true);
    expect(isSqlDialect('oracle')).toBe(false);
    expect(isSqlDialect(undefined)).toBe(false);
  });
});

describe('table names', () => {
  test('splitTableName accepts names and schema.name up to maxParts', () => {
    expect(splitTableName('jobs', 1)).toEqual(['jobs']);
    expect(splitTableName('app.jobs', 2)).toEqual(['app', 'jobs']);
    expect(splitTableName('_j1', 1, 3)).toEqual(['_j1']);
  });

  test('splitTableName refuses what isn’t an identifier, too many parts or too long', () => {
    for (const bad of ['', '1jobs', 'jo-bs', 'jobs;drop', 'a..b', '.a', 'a.', '"a"', 'a b'])
      expect(splitTableName(bad, 2)).toBeUndefined();

    expect(splitTableName('app.jobs', 1)).toBeUndefined();
    expect(splitTableName('a.b.c', 2)).toBeUndefined();
    expect(splitTableName('abcd', 1, 3)).toBeUndefined();
    expect(splitTableName(undefined, 1)).toBeUndefined();
    expect(splitTableName(42, 1)).toBeUndefined();
  });

  test('quoteIdentifier quotes each part in the dialect’s style', () => {
    expect(quoteIdentifier('postgres', 'app.jobs')).toBe('"app"."jobs"');
    expect(quoteIdentifier('sqlite', 'jobs')).toBe('"jobs"');
    expect(quoteIdentifier('mysql', 'app.jobs')).toBe('`app`.`jobs`');
  });

  test('prefixedTable and siblingTable keep the schema', () => {
    expect(prefixedTable('p_', 'jobs')).toBe('p_jobs');
    expect(prefixedTable('p_', 'jobs', 'app')).toBe('app.p_jobs');
    expect(siblingTable('jobs', '_keys')).toBe('jobs_keys');
    expect(siblingTable('app.jobs', '_keys')).toBe('app.jobs_keys');
  });

  test('versionRowSql ignores an existing row per dialect', () => {
    expect(versionRowSql('mysql', 't', 1, '0')).toBe(
      'insert ignore into `t` (version, applied_at) values (1, 0)',
    );
    expect(versionRowSql('postgres', 't', 2, 'now()')).toBe(
      'insert into "t" (version, applied_at) values (2, now()) on conflict (version) do nothing',
    );
    expect(versionRowSql('sqlite', 't', 3, '0')).toBe(
      'insert into "t" (version, applied_at) values (3, 0) on conflict (version) do nothing',
    );
  });
});

describe('ReadyOnce', () => {
  test('runs the setup once for every caller', async () => {
    let runs = 0;
    const ready = new ReadyOnce(async () => {
      runs++;
      await Bun.sleep(5);
    });

    await Promise.all([ready.ready(), ready.ready(), ready.ready()]);
    await ready.ready();
    expect(runs).toBe(1);
  });

  test('forgets a failed run, so the next call tries again', async () => {
    let runs = 0;
    const ready = new ReadyOnce(async () => {
      if (++runs === 1) throw new Error('database down');
    });
    const first = ready.ready();
    const shared = ready.ready();

    expect(shared).toBe(first);
    await expect(first).rejects.toThrow('database down');
    await ready.ready();
    await ready.ready();
    expect(runs).toBe(2);
  });
});

describe('rows and errors', () => {
  test('affectedRows reads affectedRows, else count, else 0', async () => {
    expect(affectedRows({ affectedRows: 2, count: 9 })).toBe(2);
    expect(affectedRows({ affectedRows: null, count: 3 })).toBe(3);
    expect(affectedRows({ count: 4 })).toBe(4);
    expect(affectedRows({})).toBe(0);

    const sql = open();

    await sql`create table t (id integer)`;
    await sql`insert into t (id) values (1), (2), (3)`;
    expect(affectedRows(await sql`update t set id = id + 10 where id < 3`)).toBe(2);
  });

  test('isMissingTable and isCreateRace', async () => {
    const error = await open()`select * from nope`.catch((e: unknown) => e);

    expect(isMissingTable(error)).toBe(true);
    expect(isMissingTable({ errno: '42P01' })).toBe(true);
    expect(isMissingTable({ errno: 1146 })).toBe(true);
    expect(isMissingTable({ errno: 1064 })).toBe(false);
    expect(isMissingTable(null)).toBe(false);
    expect(isCreateRace({ errno: '42P07' })).toBe(true);
    expect(isCreateRace({ errno: '23505' })).toBe(true);
    expect(isCreateRace({ errno: '42601' })).toBe(false);
  });
});

describe('epochMsSql', () => {
  test('SQLite gives the exact millisecond, the same as unixepoch(subsec)', async () => {
    const sql = new SQL(':memory:');
    const [{ v }] = await sql.unsafe<[{ v: string }]>('select sqlite_version() as v');
    const atTimes = await sql.unsafe<Array<{ ms: number; ours: number }>>(`
      with recursive n(i) as (select 0 union all select i + 1 from n where i < 99999),
      t(ms) as (select 1500000000000 + i * 7919 + (i * i % 1000) from n)
      select ms, ${epochMsSql('sqlite').replace("'now'", "strftime('%Y-%m-%d %H:%M:%f', ms / 1000.0, 'unixepoch')")} as ours
        from t`);

    // unixepoch('subsec') needs SQLite 3.42: compare with it only where it exists, reading the
    // same instant both ways in one statement, many times over.
    if (v.localeCompare('3.42', undefined, { numeric: true }) >= 0) {
      const rows = await sql.unsafe<Array<{ ours: number; subsec: number }>>(`
        with recursive n(i) as (select 0 union all select i + 1 from n where i < 4999)
        select ${epochMsSql('sqlite')} as ours, cast(unixepoch('subsec') * 1000 as integer) as subsec
          from n`);

      expect(rows.filter((r) => r.ours !== r.subsec)).toEqual([]);
    }

    expect(atTimes.filter((r) => r.ours !== r.ms)).toEqual([]);
    expect(epochMsSql('sqlite')).not.toContain('unixepoch');
    await sql.close();
  });
});

describe('transactions', () => {
  test('isBunTransaction tells a sql.begin() handle from the client', async () => {
    const sql = open();

    expect(isBunTransaction(sql)).toBe(false);
    expect(isBunTransaction({})).toBe(false);
    expect(await sql.begin(async (tx) => isBunTransaction(tx))).toBe(true);
  });

  test('outsideAppTransactions runs SQLite work in a transaction of its own', async () => {
    const sql = open();

    await ensureBusyTimeout(sql);
    expect((await sql`pragma busy_timeout`)[0]).toEqual({ timeout: 5000 });
    await sql`create table t (id integer)`;
    expect(await outsideAppTransactions(sql, 'sqlite', async (tx) => isBunTransaction(tx))).toBe(
      true,
    );
    expect(await outsideAppTransactions(sql, 'postgres', async (c) => c === sql)).toBe(true);
    // A failure rolls back only the store's own work.
    await expect(
      outsideAppTransactions(sql, 'sqlite', async (tx) => {
        await tx`insert into t (id) values (1)`;
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await sql`select count(*) as n from t`).toEqual([{ n: 0 }]);
  });
});
