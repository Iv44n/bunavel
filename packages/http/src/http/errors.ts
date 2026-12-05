import { SQL } from 'bun';
import type { Context } from './context';
import { BadRequestException, HttpException } from './exceptions';

/**
 * Turns a known non-HTTP error into an HttpException, or returns undefined to leave it alone.
 * Mappers run before exception filters pick a handler, so a filter that formats
 * HttpExceptions also formats mapped errors. Register with `app.mapErrors(...)`.
 *
 *   app.mapErrors((error) =>
 *     error instanceof PaymentDeclined ? new HttpException(402, 'Payment declined') : undefined,
 *   );
 */
export type ErrorMapper = (error: unknown, ctx: Context) => HttpException | undefined;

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
 * undefined for anything else (connection errors, syntax errors, other exceptions).
 * Useful on its own: `if (classifySqlError(e) === 'unique') ...`.
 */
export function classifySqlError(error: unknown): SqlErrorKind | undefined {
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

const DEFAULTS: Record<SqlErrorKind, { status: number; message: string }> = {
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
const LIKELY_BUGS: ReadonlySet<SqlErrorKind> = new Set([
  'notNull',
  'check',
  'invalidValue',
  'missingReference',
]);

function warnLikelyBug(
  original: unknown,
  mapped: HttpException,
  ctx: Context,
  kind: SqlErrorKind,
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
  const responses = { ...DEFAULTS };
  for (const [kind, r] of Object.entries(options.responses ?? {}) as Array<
    [SqlErrorKind, { status?: number; message?: string }]
  >) {
    responses[kind] = { ...DEFAULTS[kind], ...r };
  }
  const onMapped = options.onMappedError ?? warnLikelyBug;
  const mapper: ErrorMapper = (error, ctx) => {
    const kind = classifySqlError(error);
    if (kind === undefined) return undefined;
    const { status, message } = responses[kind];
    const body: Record<string, unknown> = { message };
    if (options.expose) {
      const e = error as Error & Record<string, unknown>;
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

type Issue = { message: string; path?: ReadonlyArray<PropertyKey | { key: PropertyKey }> };

function issuesOf(error: unknown): Issue[] | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const issues = (error as { issues?: unknown }).issues;
  if (!Array.isArray(issues) || issues.length === 0) return undefined;
  const ok = issues.every(
    (i: unknown) =>
      typeof i === 'object' &&
      i !== null &&
      typeof (i as { message?: unknown }).message === 'string' &&
      ((i as { path?: unknown }).path === undefined ||
        Array.isArray((i as { path?: unknown }).path)),
  );
  return ok ? (issues as Issue[]) : undefined;
}

/**
 * Maps schema-validation errors thrown in your own code (zod's `parse()`, valibot's `parse()`,
 * anything carrying Standard Schema `issues`) to a 400 with the same body as route validation,
 * minus `in`. Opt in with `app.mapErrors(validationErrors())`: off by default, since a schema
 * that fails on server-side data (a third-party response) would then answer 400 and show its
 * issue messages to the client. Route schemas (`@Post('/', { body })`) need no mapper.
 */
export function validationErrors(): ErrorMapper {
  return (error) => {
    if (error instanceof HttpException) return undefined;
    const issues = issuesOf(error);
    if (!issues) return undefined;
    return new BadRequestException(
      {
        message: 'Validation failed',
        issues: issues.map((issue) => ({
          path: (issue.path ?? [])
            .map((p) => String(typeof p === 'object' && p !== null ? p.key : p))
            .join('.'),
          message: issue.message,
        })),
      },
      { cause: error },
    );
  };
}

/**
 * Error mappers contributed by modules (a framework global, like `WsServer`). A provider adds
 * its mappers from its constructor, `inject(ErrorMappers).add(mapper)`, and routes use them
 * after the app's own `app.mapErrors()` mappers and before the built-in `sqlErrors()`.
 * `disableDefaultErrorMappings()` doesn't remove them: the module that added them decides
 * (e.g. `ResilienceModule.forRoot({ mapErrors: false })`).
 */
export class ErrorMappers {
  private readonly list: ErrorMapper[] = [];

  add(...mappers: ErrorMapper[]): void {
    for (const m of mappers) {
      if (typeof m !== 'function')
        throw new TypeError('ErrorMappers.add(): expected mapper functions');
    }
    this.list.push(...mappers);
  }

  /** The contributed mappers, in the order they were added. */
  all(): readonly ErrorMapper[] {
    return this.list;
  }
}
