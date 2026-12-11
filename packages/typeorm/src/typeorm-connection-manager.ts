import type { DataSource } from 'typeorm';

const PING: Partial<Record<string, string>> = {
  oracle: 'SELECT 1 FROM DUAL',
  sap: 'SELECT 1 FROM DUMMY',
};

/**
 * One per data source: destroys it on shutdown (the module built it) and pings it for health
 * checks.
 */
export class TypeOrmConnectionManager {
  constructor(
    readonly name: string,
    readonly dataSource: DataSource,
  ) {}

  /**
   * A trivial query on the data source (SQL drivers): `query`, else `SELECT 1`, or the form
   * Oracle (`FROM DUAL`) and SAP HANA (`FROM DUMMY`) need. TypeORM can't cancel a query, so an
   * aborted ping is abandoned rather than cancelled.
   */
  async ping(signal?: AbortSignal, query?: string): Promise<void> {
    signal?.throwIfAborted();

    if (!this.dataSource.isInitialized)
      throw new Error(`data source "${this.name}" is not initialized`);

    await this.dataSource.query(query ?? PING[this.dataSource.options.type] ?? 'SELECT 1');
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.dataSource.isInitialized) await this.dataSource.destroy();
  }
}
