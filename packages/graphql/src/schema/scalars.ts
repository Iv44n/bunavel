import {
  GraphQLError,
  GraphQLFloat,
  GraphQLID,
  GraphQLInt,
  GraphQLScalarType,
} from '../utils/peers';
import { Kind } from '../utils/peers/kind';

/** The ID scalar: `@Field(() => ID)`. */
export const ID = GraphQLID;
/** The Int scalar (32-bit): `@Field(() => Int)`. Plain `Number` maps to Float. */
export const Int = GraphQLInt;
/** The Float scalar. */
export const Float = GraphQLFloat;

/** A date-time with a time zone: 2026-01-31T12:00:00Z, ...T12:00:00.123+02:00. */
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):(\d{2}))$/i;

/** The shape, and every part in range: no 2026-02-30 rolling over into March. */
function isDateTime(value: string): boolean {
  const m = ISO_DATE_TIME.exec(value);

  if (!m) return false;

  const [y, mo, d, h, mi, s = '0', oh = '0', om = '0'] = m.slice(1).map((p) => p ?? undefined);
  const day = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));

  return (
    day.getUTCFullYear() === Number(y) &&
    day.getUTCMonth() === Number(mo) - 1 &&
    day.getUTCDate() === Number(d) &&
    Number(h) < 24 &&
    Number(mi) < 60 &&
    Number(s) < 60 &&
    Number(oh) < 24 &&
    Number(om) < 60
  );
}

// The messages never echo the value: it is client input, and may be large.
const toDate = (value: unknown): Date => {
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : undefined;

  if (!date || Number.isNaN(date.getTime()))
    throw new GraphQLError(`DateTime cannot represent a value of type ${typeof value}`);

  return date;
};

const parseInput = (value: unknown): Date => {
  if (typeof value !== 'string' || !isDateTime(value))
    throw new GraphQLError('DateTime must be an ISO 8601 date-time string with a time zone');

  return toDate(value);
};

/**
 * An ISO 8601 date-time string, as a `Date` in resolvers. What `@Field(() => Date)` maps to.
 */
export const DateTime = new GraphQLScalarType<Date, string>({
  name: 'DateTime',
  description: 'A date-time string in ISO 8601 format (UTC), like 2026-01-31T12:00:00.000Z.',
  // The names graphql 16 reads; 17 reads them too (and prefers coerceOutputValue and co.).
  serialize: (value) => toDate(value).toISOString(),
  parseValue: parseInput,
  parseLiteral: (ast) => parseInput(ast.kind === Kind.STRING ? ast.value : undefined),
});
