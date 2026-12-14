import { SQL } from 'bun';
import type { Context } from '../context';
import { HttpException } from '../exceptions/http.exception';
import type { ErrorMapper } from './error-mapper.interface';

/** What went wrong, independent of the database. */
export type SqlErrorKind =
  /** A unique or primary-key constraint: the row already exists. */
  | 'unique'
  /** A foreign key: the row is still referenced (or the database doesn't say which side failed). */
  | 'foreignKey'
  /** A foreign key: the referenced row doesn't exist. */
  | 'missingReference'
  | 'notNull'
  | 'check'
  /** A Postgres exclusion constraint (overlapping ranges and the like). */
  | 'exclusion'
  /** A value the column can't hold: malformed (`'abc'` as a uuid), too long, out of range. */
  | 'invalidValue';

/** Postgres SQLSTATE codes (`error.errno`). */
const PG: Record<string, SqlErrorKind> = {
  '23505': 'unique',
  '23503': 'foreignKey',
  '23001': 'foreignKey', // restrict_violation: ON DELETE RESTRICT
  '23502': 'notNull',
  '23514': 'check',
  '23P01': 'exclusion',
  '22P02': 'invalidValue', // invalid_text_representation: 'abc'::uuid, 'x'::int
  '22001': 'invalidValue', // string_data_right_truncation: varchar(n) too long
  '22003': 'invalidValue', // numeric_value_out_of_range
  '22007': 'invalidValue', // invalid_datetime_format
  '22008': 'invalidValue', // datetime_field_overflow
};

/** MySQL / MariaDB error numbers (`error.errno`). */
const MYSQL: Record<number, SqlErrorKind> = {
  1062: 'unique', // ER_DUP_ENTRY
  1586: 'unique', // ER_DUP_ENTRY_WITH_KEY_NAME
  1451: 'foreignKey', // ER_ROW_IS_REFERENCED_2: deleting/updating a referenced parent
  1217: 'foreignKey', // ER_ROW_IS_REFERENCED
  1452: 'missingReference', // ER_NO_REFERENCED_ROW_2: child points at a missing parent
  1216: 'missingReference', // ER_NO_REFERENCED_ROW
  1048: 'notNull', // ER_BAD_NULL_ERROR
  1364: 'notNull', // ER_NO_DEFAULT_FOR_FIELD (strict mode)
  3819: 'check', // ER_CHECK_CONSTRAINT_VIOLATED
  4025: 'check', // MariaDB ER_CONSTRAINT_FAILED
  1406: 'invalidValue', // ER_DATA_TOO_LONG
  1264: 'invalidValue', // ER_WARN_DATA_OUT_OF_RANGE
  1366: 'invalidValue', // ER_TRUNCATED_WRONG_VALUE_FOR_FIELD
  1292: 'invalidValue', // ER_TRUNCATED_WRONG_VALUE (bad date)
};

/** SQLite extended result codes (`error.code`). */
const SQLITE: Record<string, SqlErrorKind> = {
  SQLITE_CONSTRAINT_UNIQUE: 'unique',
  SQLITE_CONSTRAINT_PRIMARYKEY: 'unique',
  SQLITE_CONSTRAINT_FOREIGNKEY: 'foreignKey',
  SQLITE_CONSTRAINT_NOTNULL: 'notNull',
  SQLITE_CONSTRAINT_CHECK: 'check',
  SQLITE_CONSTRAINT_DATATYPE: 'invalidValue', // STRICT tables
  SQLITE_MISMATCH: 'invalidValue',
};

/** bun:sqlite throws a plain Error named 'SQLiteError' with the same `code`; Bun.sql a SQL.SQLiteError. */
function isSqliteError(error: unknown): error is Error & { code: string } {
  return (
    error instanceof SQL.SQLiteError ||
    (error instanceof Error &&
      error.name === 'SQLiteError' &&
      typeof (error as { code?: unknown }).code === 'string')
  );
}

/**
 * Classify a database error from Bun.sql (Postgres, MySQL, SQLite) or bun:sqlite, or
 * undefined for anything else (connection errors, syntax errors, other exceptions). Drizzle's
 * DrizzleQueryError is classified by the driver error it holds as `cause`; other errors with
 * a database error as `cause` are not. Useful on its own: `if (classifySqlError(e) === 'unique') ...`.
 */
export function classifySqlError(error: unknown): SqlErrorKind | undefined {
  return findSqlError(error)?.kind;
}

/**
 * Query builders known to wrap the driver's error as their `cause`. Only these are unwrapped: an
 * app's own `new Error(msg, { cause })` around a database error is a decision the app made, and
 * stays unmapped. Drizzle's `DrizzleQueryError` is recognised by its shape (`query`, `params`,
 * `cause`) as well as its class name, since minified builds rename classes.
 */
function isWrapper(error: unknown): error is Error {
  if (!(error instanceof Error) || error.cause === undefined) return false;

  if (error.constructor.name === 'DrizzleQueryError') return true;

  const shape = error as Error & { query?: unknown; params?: unknown };

  return typeof shape.query === 'string' && Array.isArray(shape.params);
}

/** The database error itself, or the one a known wrapper holds, with its kind. */
function findSqlError(error: unknown): { kind: SqlErrorKind; source: unknown } | undefined {
  const kind = classifyOne(error);

  if (kind !== undefined) return { kind, source: error };

  if (!isWrapper(error)) return undefined;

  const inner = classifyOne(error.cause);

  return inner === undefined ? undefined : { kind: inner, source: error.cause };
}

function classifyOne(error: unknown): SqlErrorKind | undefined {
  if (error instanceof SQL.PostgresError) {
    const kind = error.errno === undefined ? undefined : PG[error.errno];

    // Postgres reports both foreign-key directions as 23503; the detail tells them apart
    // (in English: a server with another lc_messages falls back to 'foreignKey').
    if (kind === 'foreignKey' && error.detail?.includes('is not present in table')) {
      return 'missingReference';
    }

    return kind;
  }

  if (error instanceof SQL.MySQLError) {
    return error.errno === undefined ? undefined : MYSQL[error.errno];
  }

  if (isSqliteError(error)) return SQLITE[error.code];

  return undefined;
}

/** @internal The status and message per kind, shared with other database mappers (bunavel/prisma). */
export const SQL_ERROR_RESPONSES: Readonly<
  Record<SqlErrorKind, { status: number; message: string }>
> = {
  unique: { status: 409, message: 'Already exists' },
  foreignKey: { status: 409, message: 'Conflicts with related records' },
  missingReference: { status: 422, message: 'Related record not found' },
  notNull: { status: 422, message: 'Missing required value' },
  check: { status: 422, message: 'Value not allowed' },
  exclusion: { status: 409, message: 'Conflicts with an existing record' },
  invalidValue: { status: 400, message: 'Invalid value' },
};

export interface SqlErrorsOptions {
  /**
   * Add the database's own message and details (`detail`, `constraint`, `table`, `column`)
   * to the response body. Default false: they name tables, columns and sometimes values,
   * so only turn this on in development.
   */
  expose?: boolean;
  /** Override the status and/or message per kind, e.g. `{ foreignKey: { status: 422 } }`. */
  responses?: Partial<Record<SqlErrorKind, { status?: number; message?: string }>>;
  /**
   * Called for every error this mapper turns into a response. The default warns (with the
   * route and request id) for kinds that usually mean a bug or missing validation, namely
   * `notNull`, `check`, `invalidValue` and `missingReference`, since they no longer reach
   * `onUnhandledError`. `unique`, `foreignKey` and `exclusion` are expected races and stay
   * quiet. Pass `() => {}` to silence it, or send them to your logger.
   */
  onMappedError?: (
    original: unknown,
    mapped: HttpException,
    ctx: Context,
    kind: SqlErrorKind,
  ) => void;
}

/** Kinds that usually mean the app let bad input through, rather than a normal race. */
const LIKELY_BUGS: ReadonlySet<string> = new Set([
  'notNull',
  'check',
  'invalidValue',
  'missingReference',
] satisfies SqlErrorKind[]);

/**
 * @internal The default onMappedError of database mappers: warns for kinds that usually mean
 * missing validation (`notNull`, `check`, `invalidValue`, `missingReference`).
 */
export function warnLikelyBug(
  original: unknown,
  mapped: HttpException,
  ctx: Context,
  kind: string,
): void {
  if (!LIKELY_BUGS.has(kind)) return;

  // ctx may be a bare object when the mapper is called directly.
  const route = ctx?.route ? ` in ${ctx.route.method} ${ctx.route.path}` : '';
  const id = ctx?.requestId === undefined ? '' : ` [${ctx.requestId}]`;

  console.warn(
    `[bunavel] Database rejected a value (${kind})${route}${id}, answered ${mapped.status}; ` +
      'this usually means missing validation:',
    original,
  );
}

const SQL_ERRORS: unique symbol = Symbol.for('bunavel:sql-errors');

/**
 * Maps constraint violations from Bun.sql (Postgres, MySQL, SQLite) and bun:sqlite to 4xx
 * responses instead of 500s: unique → 409, foreign key → 409 (422 when the referenced row
 * is missing, where the database says so), not-null and check → 422, malformed values → 400.
 * Response bodies hold only a generic message unless `expose` is set. On by default;
 * passing your own `sqlErrors({...})` to `app.mapErrors()` replaces the default one.
 */
export function sqlErrors(options: SqlErrorsOptions = {}): ErrorMapper {
  const responses = { ...SQL_ERROR_RESPONSES };

  for (const [kind, r] of Object.entries(options.responses ?? {}) as Array<
    [SqlErrorKind, { status?: number; message?: string }]
  >) {
    responses[kind] = { ...SQL_ERROR_RESPONSES[kind], ...r };
  }

  const onMapped = options.onMappedError ?? warnLikelyBug;

  const mapper: ErrorMapper = (error, ctx) => {
    const found = findSqlError(error);

    if (found === undefined) return undefined;

    const { kind, source } = found;
    const { status, message } = responses[kind];
    const body: Record<string, unknown> = { message };

    if (options.expose) {
      // The driver's error, not a wrapper's: it carries the database's fields.
      const e = source as Error & Record<string, unknown>;

      body.detail = e.message;

      if (e.code !== undefined) body.code = e.code;

      if (e.errno !== undefined) body.errno = e.errno;

      // Postgres names them; on SQLite errors `column` is a source position, so strings only.
      for (const field of ['constraint', 'table', 'column'] as const) {
        if (typeof e[field] === 'string') body[field] = e[field];
      }

      if (typeof e.detail === 'string') body.dbDetail = e.detail;
    }

    const mapped = new HttpException(status, body, { cause: error });

    onMapped(error, mapped, ctx, kind);

    return mapped;
  };

  Object.defineProperty(mapper, SQL_ERRORS, { value: true });

  return mapper;
}

/** @internal True for mappers built by sqlErrors(). */
export function isSqlErrorsMapper(mapper: ErrorMapper): boolean {
  return (mapper as unknown as Record<symbol, unknown>)[SQL_ERRORS] === true;
}
