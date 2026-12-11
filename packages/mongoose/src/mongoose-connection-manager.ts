import type { Connection } from 'mongoose';
import { stopConnecting } from './utils/create-connection';

/** One per connection: destroys it on shutdown and pings it for health checks. */
export class MongooseConnectionManager {
  constructor(
    readonly name: string,
    readonly connection: Connection,
  ) {}

  /** A `ping` command on the connection's database, cancelled when `signal` aborts. */
  async ping(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const db = this.connection.readyState === 1 ? this.connection.db : undefined;

    if (!db) throw new Error(`connection "${this.name}" is not connected`);

    await db.command({ ping: 1 }, { signal });
  }

  /** Destroys the connection, which also drops it from `mongoose.connections`. */
  async onApplicationShutdown(): Promise<void> {
    stopConnecting(this.connection);
    await this.connection.destroy();
  }
}
