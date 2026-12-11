import type { RedisClient } from 'bun';
import type { ServerLogger } from '../../../server/microservice-server';

/** ms between two readings of Redis's clock. */
const RESYNC_INTERVAL = 60_000;
/** ms before a failed first reading is tried again (the offset is still a guess). */
const FIRST_RETRY = 1000;
/** ms between two warnings about expired requests. */
const EXPIRED_WARN_INTERVAL = 10_000;

/**
 * Redis's clock as this server sees it. An entry's id carries Redis's time when it was added,
 * so a request's age is measured on that one clock, whatever the client's or this server's
 * says. Read with TIME when listening, and again now and then.
 */
export class RedisClock {
  /** Redis's time minus this process's, in ms. */
  private offset = 0;
  private syncedAt = Number.NEGATIVE_INFINITY;
  /** It has read Redis's clock once. */
  private read = false;
  private syncing: Promise<void> | undefined;

  constructor(private readonly client: () => RedisClient | undefined) {}

  async sync(): Promise<void> {
    const client = this.client();

    if (!client) return;

    const before = Date.now();
    let redis: number;

    try {
      const [seconds, micros] = (await client.send('TIME', [])) as [string, string];

      redis = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);

      if (!Number.isFinite(redis)) throw new Error(`REDIS: an unreadable TIME reply`);
    } catch (error) {
      // Refused (an ACL), or failing after a reading it can keep using: tried again once per
      // RESYNC_INTERVAL, not on every request. Else (never read yet) again in a second.
      const denied = /NOPERM|permission/i.test(String((error as Error)?.message));
      const wait = denied || this.read ? RESYNC_INTERVAL : FIRST_RETRY;

      this.syncedAt = Date.now() - RESYNC_INTERVAL + wait;
      throw error;
    }

    const after = Date.now();

    // Taken halfway through the round trip.
    this.offset = redis - (before + after) / 2;
    this.read = true;
    this.syncedAt = after;
  }

  /** Redis's time now (read again in the background once the last reading is old). */
  now(): number {
    if (Date.now() - this.syncedAt > RESYNC_INTERVAL && !this.syncing)
      this.syncing = this.sync()
        .catch(() => {})
        .finally(() => (this.syncing = undefined));

    return Date.now() + this.offset;
  }
}

/** When Redis added the entry `id` (`<ms>-<seq>`), in ms. */
export const entryTime = (id: string): number => Number(id.slice(0, id.indexOf('-')));

/**
 * Whether a request entry is past its client's timeout: `t` (ms) from when Redis added it.
 * `x`, an absolute deadline on the client's clock, is what earlier clients sent.
 */
export function isExpired(fields: Record<string, string>, id: string, clock: RedisClock): boolean {
  if (fields.t !== undefined) {
    const timeout = Number(fields.t);

    return timeout > 0 && clock.now() - entryTime(id) > timeout;
  }

  return fields.x !== undefined && Number(fields.x) < Date.now();
}

/** Warns of requests skipped as expired, once per EXPIRED_WARN_INTERVAL with the count since. */
export class ExpiredWarnings {
  private skipped = 0;
  private lastWarned = Number.NEGATIVE_INFINITY;

  constructor(private readonly logger: ServerLogger) {}

  skip(route: string, id: string | undefined): void {
    this.skipped++;
    this.logger.debug?.(`REDIS: request ${id} on "${route}" expired before it ran`);
    const now = Date.now();

    if (now - this.lastWarned < EXPIRED_WARN_INTERVAL) return;

    this.logger.warn(
      `REDIS: ${this.skipped} request(s) expired before they ran, so they were acked unrun (their clients stopped waiting); the last on "${route}". Servers are behind their clients' timeouts`,
    );
    this.lastWarned = now;
    this.skipped = 0;
  }
}
