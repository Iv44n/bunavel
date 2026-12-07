import type { PrismaClientLike } from './prisma.types';
import { isOwned } from './utils/create-client';

/**
 * One per client: disconnects it on shutdown when the module owns it (it built it from your
 * class, or `autoDisconnect` is set), never when it is borrowed, and pings it for health
 * checks.
 */
export class PrismaConnectionManager {
  readonly owned: boolean;

  constructor(
    readonly name: string,
    readonly client: PrismaClientLike,
  ) {
    this.owned = isOwned(client);
  }

  /**
   * `SELECT 1` through the client. Prisma can't cancel a query, so an aborted ping is
   * abandoned rather than cancelled (the health check's timeout still reports it down).
   */
  async ping(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await this.client.$executeRawUnsafe('SELECT 1');
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.owned) await this.client.$disconnect();
  }
}
