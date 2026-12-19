import { DriverAdapterError, type MappedError } from './driver-adapter.types';

/** The fields of Bun.sql's `PostgresError` this reads (`errno` is the SQLSTATE). */
interface PgError {
  code?: string;
  errno?: string;
  message: string;
  detail?: string;
  hint?: string;
  severity?: string;
  constraint?: string;
  table?: string;
  column?: string;
}

const CONNECTION_LOST = new Set([
  'ERR_POSTGRES_CONNECTION_CLOSED',
  'ERR_POSTGRES_IDLE_TIMEOUT',
  'ERR_POSTGRES_LIFETIME_TIMEOUT',
  'ECONNRESET',
]);
const UNREACHABLE = new Set([
  'ERR_POSTGRES_CONNECTION_FAILED',
  'ERR_POSTGRES_CONNECTION_REFUSED',
  'ERR_POSTGRES_CONNECTION_TIMEOUT',
  'ECONNREFUSED',
  'ENOTFOUND',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
]);

/** The fields named in a constraint error's detail: `Key (a, b)=(...)`. */
function keyFields(detail: string | undefined): string[] | undefined {
  return detail?.match(/Key \(([^)]+)\)/)?.[1]?.split(', ');
}

function quoted(message: string): string | undefined {
  return message.match(/"([^"]+)"/)?.[1];
}

function constraintOf(e: PgError) {
  const fields = keyFields(e.detail);

  if (e.constraint) return { index: e.constraint };

  return fields ? { fields } : undefined;
}

/**
 * A Bun.sql error as Prisma's mapped error, so the client raises its usual codes (P2002...).
 * `undefined` for an error that didn't come from Postgres or the connection.
 */
export function mapError(error: unknown): MappedError | undefined {
  const e = error as PgError;

  if (typeof e?.code === 'string' && CONNECTION_LOST.has(e.code))
    return { kind: 'ConnectionClosed' };

  if (typeof e?.code === 'string' && UNREACHABLE.has(e.code))
    return { kind: 'DatabaseNotReachable' };

  const state = e?.errno;

  if (typeof state !== 'string') return undefined;

  // As adapter-pg does: Prisma reports these as the error's `Code` and `Message`.
  return { originalCode: state, originalMessage: e.message, ...byState(e, state) };
}

/** The mapped error for a Postgres SQLSTATE. */
function byState(e: PgError, state: string): MappedError {
  switch (state) {
    case '22001':
      return { kind: 'LengthMismatch', column: e.column };
    case '22003':
      return { kind: 'ValueOutOfRange', cause: e.message };
    case '22P02':
      return { kind: 'InvalidInputValue', message: e.message };
    case '23505':
      return { kind: 'UniqueConstraintViolation', constraint: constraintOf(e), table: e.table };

    case '23502': {
      const fields = e.column ? [e.column] : keyFields(e.detail);

      return { kind: 'NullConstraintViolation', constraint: fields ? { fields } : undefined };
    }

    case '23503':
      return {
        kind: 'ForeignKeyConstraintViolation',
        constraint: e.column ? { fields: [e.column] } : constraintOf(e),
      };
    case '23001':
      return { kind: 'RestrictViolation', constraint: constraintOf(e) };
    case '3D000':
      return { kind: 'DatabaseDoesNotExist', db: quoted(e.message) };
    case '28000':
      return { kind: 'DatabaseAccessDenied', db: quoted(e.message) };
    case '28P01':
      return { kind: 'AuthenticationFailed', user: quoted(e.message) };
    case '40001':
    case '40P01':
      return { kind: 'TransactionWriteConflict' };
    case '42P01':
      return { kind: 'TableDoesNotExist', table: quoted(e.message) };
    case '42703':
      return { kind: 'ColumnNotFound', column: quoted(e.message) };
    case '42P04':
      return { kind: 'DatabaseAlreadyExists', db: quoted(e.message) };
    case '53300':
      return { kind: 'TooManyConnections', cause: e.message };
    default:
      return {
        kind: 'postgres',
        code: state,
        severity: e.severity ?? 'N/A',
        message: e.message,
        detail: e.detail,
        column: e.column,
        hint: e.hint,
      };
  }
}

/** Rethrows a Bun.sql error as the error Prisma reads; anything else as it is. */
export function rethrow(error: unknown): never {
  const mapped = error instanceof DriverAdapterError ? undefined : mapError(error);

  throw mapped ? new DriverAdapterError(mapped) : error;
}
