import { type Context, type ErrorMapper, HttpException, type SqlErrorKind } from '@bunavel/http';
import { SQL_ERROR_RESPONSES, warnLikelyBug } from '@bunavel/http/internal';

/**
 * The database mapping's kinds that Prisma reports (all but `exclusion`), plus `notFound`
 * (the record an operation is about doesn't exist) and `conflict` (a write conflict or
 * deadlock: the transaction can be retried).
 */
export type PrismaErrorKind = Exclude<SqlErrorKind, 'exclusion'> | 'notFound' | 'conflict';

/** A Prisma error with a P-code, as the generated client throws it (any copy of the runtime). */
type KnownRequestError = Error & { code: string; meta?: Record<string, unknown> };

/** Prisma error codes, by what they mean for the request. */
const CODES: Record<string, PrismaErrorKind> = {
  P2000: 'invalidValue', // value too long for the column
  P2001: 'notFound', // the record searched for in the where condition doesn't exist
  P2002: 'unique',
  P2004: 'check', // a constraint failed on the database
  P2007: 'invalidValue', // data validation (malformed input value)
  P2011: 'notNull',
  P2014: 'foreignKey', // the change would break a required relation
  P2015: 'missingReference', // a related record could not be found
  P2018: 'missingReference', // the required connected records were not found
  P2020: 'invalidValue', // value out of range
  P2023: 'invalidValue', // inconsistent column data ('abc' as a uuid)
  P2033: 'invalidValue', // a number too large for a 64-bit integer
  P2034: 'conflict', // write conflict or deadlock
};

const RESPONSES: Record<PrismaErrorKind, { status: number; message?: string }> = {
  unique: SQL_ERROR_RESPONSES.unique,
  foreignKey: SQL_ERROR_RESPONSES.foreignKey,
  missingReference: SQL_ERROR_RESPONSES.missingReference,
  notNull: SQL_ERROR_RESPONSES.notNull,
  check: SQL_ERROR_RESPONSES.check,
  invalidValue: SQL_ERROR_RESPONSES.invalidValue,
  // No message: `<Model> not found`, see prismaErrors().
  notFound: { status: 404 },
  conflict: { status: 409, message: 'Conflicting write, try again' },
};

function isKnownRequestError(error: unknown): error is KnownRequestError {
  return (
    error instanceof Error &&
    error.name === 'PrismaClientKnownRequestError' &&
    typeof (error as { code?: unknown }).code === 'string'
  );
}

/**
 * P2003 covers both directions of a foreign key. The driver adapter's error tells them apart
 * where the database does: MySQL and MariaDB by error number, Postgres by its message (in
 * English: a server with another lc_messages falls back to `foreignKey`). Otherwise it is
 * `foreignKey`, as in the SQL mapping.
 */
function foreignKeyKind(error: KnownRequestError): PrismaErrorKind {
  const cause = (error.meta?.driverAdapterError as { cause?: Record<string, unknown> } | undefined)
    ?.cause;
  const code = cause?.originalCode === undefined ? undefined : String(cause.originalCode);
  const message = typeof cause?.originalMessage === 'string' ? cause.originalMessage : '';

  if (code === '1452' || code === '1216') return 'missingReference';

  if (code === '23503' && message.startsWith('insert or update on table'))
    return 'missingReference';

  return 'foreignKey';
}

/**
 * P2025 is usually the record an operation is about (update(), delete(),
 * findUniqueOrThrow()): `notFound`. When it is a record a nested connect or a required
 * relation needs, the request named a related record that doesn't exist: `missingReference`,
 * as a foreign key would be.
 */
function recordKind(error: KnownRequestError): PrismaErrorKind {
  const { operation, neededFor, expectedRows } = error.meta ?? {};

  // 'a nested connect' and, on purpose, 'a nested disconnect': both name a related record
  // the request expected, so both answer like a foreign key (422), not as the missing target.
  if (typeof operation === 'string' && operation.includes('connect')) return 'missingReference';

  // Fewer related records found than a connect listed (INCOMPLETE_CONNECT_INPUT).
  if (expectedRows !== undefined) return 'missingReference';

  return typeof neededFor === 'string' && neededFor !== '' ? 'missingReference' : 'notFound';
}

/**
 * The kind of a Prisma error (`PrismaClientKnownRequestError`), or undefined for anything
 * else (connection errors, other exceptions, codes without an HTTP meaning).
 */
export function classifyPrismaError(error: unknown): PrismaErrorKind | undefined {
  if (!isKnownRequestError(error)) return undefined;

  if (error.code === 'P2003') return foreignKeyKind(error);

  if (error.code === 'P2025') return recordKind(error);

  return CODES[error.code];
}

export interface PrismaErrorsOptions {
  /**
   * Add Prisma's message, `code` and `meta` (field, constraint and relation names) to the
   * response body. Default false: only turn this on in development.
   */
  expose?: boolean;
  /**
   * Override the status and/or message per kind, e.g. `{ foreignKey: { status: 422 } }`.
   * `notFound`'s default message names the Prisma model (`Cat not found`); give one here to
   * keep model names out of responses.
   */
  responses?: Partial<Record<PrismaErrorKind, { status?: number; message?: string }>>;
  /**
   * Called for every error this mapper turns into a response. The default warns for
   * `notNull`, `check`, `invalidValue` and `missingReference`, as the database mapping does.
   */
  onMappedError?: (
    original: unknown,
    mapped: HttpException,
    ctx: Context,
    kind: PrismaErrorKind,
  ) => void;
}

/**
 * Maps Prisma's known request errors to 4xx responses, with the statuses of the built-in
 * database mapping: P2002 (unique) → 409; P2003 (foreign key) → 409, or 422 when the
 * referenced record is missing and the database says so; P2025 (record not found) → 404
 * `<Model> not found`, or 422 for a record a nested connect needs; P2011 (not null) and
 * P2004 (check) → 422; malformed values → 400; P2034 (write conflict) → 409.
 * Register it like any mapper: `app.mapErrors(prismaErrors())`.
 */
export function prismaErrors(options: PrismaErrorsOptions = {}): ErrorMapper {
  const responses = { ...RESPONSES };

  for (const [kind, r] of Object.entries(options.responses ?? {}) as Array<
    [PrismaErrorKind, { status?: number; message?: string }]
  >) {
    responses[kind] = { ...responses[kind], ...r };
  }

  const onMapped = options.onMappedError ?? warnLikelyBug;

  return (error, ctx) => {
    const kind = classifyPrismaError(error);

    if (kind === undefined) return undefined;

    const e = error as KnownRequestError;
    const { status, message = `${modelOf(e) ?? 'Record'} not found` } = responses[kind];
    const body: Record<string, unknown> = { message };

    if (options.expose) {
      body.detail = e.message;
      body.code = e.code;

      if (e.meta !== undefined) body.meta = e.meta;
    }

    const mapped = new HttpException(status, body, { cause: error });

    onMapped(error, mapped, ctx, kind);

    return mapped;
  };
}

/** The model of the missing record: a nested operation's own model, else the query's. */
function modelOf(error: KnownRequestError): string | undefined {
  const model = error.meta?.model ?? error.meta?.modelName;

  return typeof model === 'string' ? model : undefined;
}
