import { Database, type Statement } from 'bun:sqlite';
import { hasTail } from './sql-tail';

/** The options TypeORM's `better-sqlite3` driver opens a database with. */
interface OpenOptions {
  readonly?: boolean;
  fileMustExist?: boolean;
  timeout?: number;
}

/** better-sqlite3 returns BLOBs as `Buffer`, which TypeORM's `blob` columns expect. */
function toBuffers<T>(rows: T[]): T[] {
  for (const row of rows as Record<string, unknown>[])
    for (const key in row) {
      const value = row[key];

      if (value instanceof Uint8Array && !Buffer.isBuffer(value))
        row[key] = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }

  return rows;
}

/** A prepared statement as TypeORM's driver uses it: `reader`, `all()` and `run()`. */
class BunSqliteStatement {
  /** Whether the statement returns rows (a `SELECT`, or anything with `RETURNING`). */
  readonly reader: boolean;

  constructor(private readonly statement: Statement) {
    this.reader = statement.columnNames.length > 0;
  }

  all(...params: unknown[]): unknown[] {
    return toBuffers(this.statement.all(...(params as never[])) as unknown[]);
  }

  get(...params: unknown[]): unknown {
    return this.all(...params)[0];
  }

  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint } {
    return this.statement.run(...(params as never[]));
  }
}

/**
 * bun:sqlite with the slice of better-sqlite3's API TypeORM's `better-sqlite3` driver uses, so
 * TypeORM runs on Bun's built-in SQLite instead of a native addon:
 *
 *   TypeOrmModule.forRoot({ type: 'better-sqlite3', database: 'app.db' }) // picks this driver
 *   new DataSource({ type: 'better-sqlite3', database: 'app.db', driver: BunSqliteDriver })
 *
 * `timeout` becomes SQLite's `busy_timeout`. The `Database` itself is `db.native`. Unlike
 * better-sqlite3: an object or `undefined` parameter binds `NULL`, `verbose` and
 * `nativeBinding` are ignored, `prepareDatabase` receives this object, and the SQLCipher
 * `key` is refused.
 */
export class BunSqliteDriver {
  readonly native: Database;

  constructor(filename: string, options: OpenOptions = {}) {
    const { readonly = false, fileMustExist = false, timeout = 5000 } = options;

    this.native = readonly
      ? new Database(filename, { readonly: true })
      : new Database(filename, { readwrite: true, create: !fileMustExist });
    this.native.run(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(timeout))}`);
  }

  /** Whether a transaction is open on the connection. */
  get inTransaction(): boolean {
    return this.native.inTransaction;
  }

  /**
   * One statement, prepared. A string with more than one is refused, as better-sqlite3 does
   * (bun:sqlite would run only the first); `exec()` runs several.
   */
  prepare(sql: string): BunSqliteStatement {
    if (hasTail(sql))
      throw new RangeError('The supplied SQL string contains more than one statement');

    return new BunSqliteStatement(this.native.prepare(sql));
  }

  /**
   * `PRAGMA <source>`'s rows (`{ simple: true }`: the first value of the first row). SQLCipher's
   * `key` and `rekey` are refused: bun:sqlite has no encryption, and ignoring them would write
   * the database in plain text.
   */
  pragma(source: string, options: { simple?: boolean } = {}): unknown {
    if (/^\s*(?:"?\w+"?\s*\.\s*)?(?:re)?key\b/i.test(source))
      throw new Error(
        'BunSqliteDriver: bun:sqlite has no SQLCipher encryption, so the `key` option (PRAGMA' +
          ' key/rekey) is refused rather than ignored; pass a SQLCipher build of better-sqlite3' +
          ' as `driver` to encrypt',
      );

    const rows = this.native.prepare(`PRAGMA ${source}`).all() as Record<string, unknown>[];

    if (!options.simple) return rows;

    const first = rows[0];

    return first ? Object.values(first)[0] : undefined;
  }

  exec(sql: string): this {
    this.native.run(sql);

    return this;
  }

  close(): void {
    this.native.close();
  }
}
