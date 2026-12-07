/*
 * The parts of Prisma's driver adapter contract (`@prisma/driver-adapter-utils`, Prisma 7) that
 * `PrismaBunSql` implements, declared here so this package needs no Prisma package to typecheck.
 * They match Prisma's types structurally, so a `PrismaBunSql` is accepted as `adapter` by a
 * generated `PrismaClient`.
 */

/** Prisma's column type codes (`ColumnTypeEnum`): how the client decodes each column. */
export const ColumnType = {
  Int32: 0,
  Int64: 1,
  Float: 2,
  Double: 3,
  Numeric: 4,
  Boolean: 5,
  Character: 6,
  Text: 7,
  Date: 8,
  Time: 9,
  DateTime: 10,
  Json: 11,
  Enum: 12,
  Bytes: 13,
  Uuid: 15,
  Int32Array: 64,
  Int64Array: 65,
  FloatArray: 66,
  DoubleArray: 67,
  NumericArray: 68,
  BooleanArray: 69,
  CharacterArray: 70,
  TextArray: 71,
  DateArray: 72,
  TimeArray: 73,
  DateTimeArray: 74,
  JsonArray: 75,
  BytesArray: 77,
  UuidArray: 78,
} as const;

export type ColumnTypeCode = (typeof ColumnType)[keyof typeof ColumnType];

export type ArgType = {
  scalarType: string;
  dbType?: string;
  arity: 'scalar' | 'list';
};

export type SqlQuery = { sql: string; args: unknown[]; argTypes: ArgType[] };

export interface SqlResultSet {
  columnTypes: ColumnTypeCode[];
  columnNames: string[];
  rows: unknown[][];
  lastInsertId?: string;
}

export type IsolationLevel =
  | 'READ UNCOMMITTED'
  | 'READ COMMITTED'
  | 'REPEATABLE READ'
  | 'SNAPSHOT'
  | 'SERIALIZABLE';

/** What Prisma reads from a failed query: `{ kind, ... }`, Prisma's `MappedError`. */
export type MappedError = { kind: string } & Record<string, unknown>;

export interface SqlQueryable {
  readonly provider: 'postgres';
  readonly adapterName: string;
  queryRaw(query: SqlQuery): Promise<SqlResultSet>;
  executeRaw(query: SqlQuery): Promise<number>;
}

export interface Transaction extends SqlQueryable {
  readonly options: { usePhantomQuery: boolean };
  commit(): Promise<void>;
  rollback(): Promise<void>;
  createSavepoint(name: string): Promise<void>;
  rollbackToSavepoint(name: string): Promise<void>;
  releaseSavepoint(name: string): Promise<void>;
}

export interface SqlDriverAdapter extends SqlQueryable {
  executeScript(script: string): Promise<void>;
  startTransaction(isolationLevel?: IsolationLevel): Promise<Transaction>;
  getConnectionInfo(): { schemaName?: string; supportsRelationJoins: boolean };
  dispose(): Promise<void>;
}

/**
 * Prisma recognises an adapter's error by this name and reads the mapped error from `cause`
 * (as `DriverAdapterError` from `@prisma/driver-adapter-utils` does), so unique violations
 * surface as `P2002` and so on.
 */
export class DriverAdapterError extends Error {
  override name = 'DriverAdapterError';
  override cause: MappedError;

  constructor(payload: MappedError) {
    super(typeof payload.message === 'string' ? payload.message : payload.kind);
    this.cause = payload;
  }
}
