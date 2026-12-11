import {
  ColumnType,
  DriverAdapterError,
  type ArgType,
  type ColumnTypeCode,
} from './driver-adapter.types';

/** Postgres type OIDs Prisma reads, with the column type it decodes them as. */
const SCALARS: Record<number, ColumnTypeCode> = {
  16: ColumnType.Boolean,
  17: ColumnType.Bytes,
  18: ColumnType.Character,
  19: ColumnType.Text, // name
  20: ColumnType.Int64,
  21: ColumnType.Int32,
  23: ColumnType.Int32,
  25: ColumnType.Text,
  26: ColumnType.Int64, // oid
  114: ColumnType.Json,
  142: ColumnType.Text, // xml
  650: ColumnType.Text, // cidr
  700: ColumnType.Float,
  701: ColumnType.Double,
  790: ColumnType.Numeric, // money
  869: ColumnType.Text, // inet
  1042: ColumnType.Text, // bpchar
  1043: ColumnType.Text, // varchar
  1082: ColumnType.Date,
  1083: ColumnType.Time,
  1114: ColumnType.DateTime,
  1184: ColumnType.DateTime,
  1266: ColumnType.Time,
  1560: ColumnType.Text, // bit
  1562: ColumnType.Text, // varbit
  1700: ColumnType.Numeric,
  2950: ColumnType.Uuid,
  3802: ColumnType.Json,
};

/** Array OIDs: their column type, and the OID of their elements. */
const ARRAYS: Record<number, [ColumnTypeCode, number]> = {
  1000: [ColumnType.BooleanArray, 16],
  1001: [ColumnType.BytesArray, 17],
  1002: [ColumnType.CharacterArray, 18],
  1005: [ColumnType.Int32Array, 21],
  1007: [ColumnType.Int32Array, 23],
  1009: [ColumnType.TextArray, 25],
  1014: [ColumnType.TextArray, 1042],
  1015: [ColumnType.TextArray, 1043],
  1016: [ColumnType.Int64Array, 20],
  1028: [ColumnType.Int64Array, 26],
  1021: [ColumnType.FloatArray, 700],
  1022: [ColumnType.DoubleArray, 701],
  1231: [ColumnType.NumericArray, 1700],
  791: [ColumnType.NumericArray, 790],
  1182: [ColumnType.DateArray, 1082],
  1183: [ColumnType.TimeArray, 1083],
  1115: [ColumnType.DateTimeArray, 1114],
  1185: [ColumnType.DateTimeArray, 1184],
  199: [ColumnType.JsonArray, 114],
  3807: [ColumnType.JsonArray, 3802],
  2951: [ColumnType.UuidArray, 2950],
  143: [ColumnType.TextArray, 142],
  651: [ColumnType.TextArray, 650],
  1041: [ColumnType.TextArray, 869],
  1561: [ColumnType.TextArray, 1560],
  1563: [ColumnType.TextArray, 1562],
};

/** Names for the types Prisma can't read, for its error message. */
const UNSUPPORTED: Record<number, string> = {
  600: 'point',
  601: 'lseg',
  602: 'path',
  603: 'box',
  604: 'polygon',
  628: 'line',
  718: 'circle',
  774: 'macaddr8',
  829: 'macaddr',
  1186: 'interval',
  1270: '_timetz',
  1187: '_interval',
  2249: 'record',
  2278: 'void',
  3614: 'tsvector',
  3615: 'tsquery',
  3904: 'int4range',
  3906: 'numrange',
  3908: 'tsrange',
  3910: 'tstzrange',
  3912: 'daterange',
  3926: 'int8range',
};

/** User-defined types (enums, domains) start here; Prisma reads them as text. */
const FIRST_USER_OID = 16384;

/** The column type of a Postgres OID, or Prisma's `UnsupportedNativeDataType` error. */
export function columnTypeOf(oid: number): ColumnTypeCode {
  const scalar = SCALARS[oid];

  if (scalar !== undefined) return scalar;

  const array = ARRAYS[oid];

  if (array) return array[0];

  if (oid >= FIRST_USER_OID) return ColumnType.Text;

  throw new DriverAdapterError({
    kind: 'UnsupportedNativeDataType',
    type: UNSUPPORTED[oid] ?? `oid ${oid}`,
  });
}

/**
 * The shortest decimal that reads back as the same `real` (float4). Bun.sql hands a `real` over
 * widened to a double (0.1 becomes 0.10000000149011612); `pg` parses Postgres's text, which
 * is already the shortest form.
 */
function shortestFloat4(value: number): number {
  if (!Number.isFinite(value)) return value;

  const target = Math.fround(value);

  for (let digits = 1; digits <= 9; digits++) {
    const candidate = Number(value.toPrecision(digits));

    if (Math.fround(candidate) === target) return candidate;
  }

  return value;
}

/**
 * Turns what Bun.sql decoded into what Prisma expects of a Postgres driver (the text forms
 * `pg` gives): int8 and numeric as strings, dates as `YYYY-MM-DD`, timestamps as ISO strings,
 * JSON as its text, bytes as a `Uint8Array`, arrays as plain arrays.
 */
export function normalizeValue(oid: number, value: unknown): unknown {
  if (value === null || value === undefined) return null;

  const array = ARRAYS[oid];

  if (array) {
    // Over the binary protocol (a query with parameters) Bun.sql decodes int4[] and float4[]
    // as an Int32Array or Float32Array.
    const items =
      ArrayBuffer.isView(value) && !(value instanceof DataView)
        ? Array.from(value as unknown as ArrayLike<unknown>)
        : value;

    if (!Array.isArray(items)) return items;

    return items.map((v) => normalizeValue(array[1], v));
  }

  switch (oid) {
    case 700:
      return typeof value === 'number' ? shortestFloat4(value) : value;
    case 20:
    case 26:
    case 1700:
      return String(value);
    case 790:
      return String(value).replace(/[^\d.-]/g, '');
    case 1082:
      return value instanceof Date ? value.toISOString().slice(0, 10) : value;
    case 1114:
    case 1184:
      return value instanceof Date ? value.toISOString() : value;
    case 1266:
      return typeof value === 'string' ? value.replace(/[+-]\d{2}(:\d{2})?$/, '') : value;
    case 114:
    case 3802:
      return JSON.stringify(value);
    case 17:
      return value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBuffer);
    default:
      return value;
  }
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function formatDate(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function formatTime(d: Date): string {
  const ms = d.getUTCMilliseconds();

  return (
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` +
    (ms ? `.${pad(ms, 3)}` : '')
  );
}

/** How a Bun.sql handle binds JSON: `sql.json()` and `sql.array()`. */
export interface JsonBinder {
  json(value: unknown): unknown;
  array(values: unknown[], type: 'JSON' | 'JSONB'): unknown;
}

const parsed = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);

/**
 * A Prisma argument as Bun.sql binds it. Date-times carry an explicit `+00:00`, so a
 * `timestamptz` gets the instant Prisma meant whatever the session's `TimeZone` (Postgres
 * ignores the offset for a plain `timestamp`). Prisma sends JSON as its text, which Bun would
 * store as a JSON string, so a `Json` value goes through `sql.json()` parsed, and a `Json[]`
 * through `sql.array(values, 'JSONB')` with each element parsed and wrapped in `sql.json()`.
 */
export function mapArg(arg: unknown, type: ArgType | undefined, bind: JsonBinder): unknown {
  if (arg === null || arg === undefined) return null;

  if (type?.scalarType === 'json') {
    if (type.arity === 'scalar') return bind.json(parsed(arg));

    if (Array.isArray(arg))
      return bind.array(
        arg.map((v) => bind.json(parsed(v))), // one JSON value each, arrays included
        type.dbType === 'JSON' ? 'JSON' : 'JSONB',
      );
  }

  if (Array.isArray(arg) && type?.arity === 'list') return arg.map((v) => mapArg(v, type, bind));

  let value = arg;

  if (typeof value === 'string' && type?.scalarType === 'datetime') value = new Date(value);

  if (value instanceof Date) {
    switch (type?.dbType) {
      case 'DATE':
        return formatDate(value);
      case 'TIME':
      case 'TIMETZ':
        return formatTime(value);
      default:
        return `${formatDate(value)} ${formatTime(value)}+00:00`;
    }
  }

  if (typeof value === 'string' && type?.scalarType === 'bytes')
    return Buffer.from(value, 'base64');

  if (ArrayBuffer.isView(value))
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);

  return value;
}
