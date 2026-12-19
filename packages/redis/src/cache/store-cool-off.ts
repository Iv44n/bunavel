import { STORE_COOL_OFF_MS } from '../redis.constants';

/**
 * The route cache's view of its store's health. A failure or a timeout leaves the store
 * alone for a cool-off (requests are served without it, without waiting), and is logged as
 * one line per cool-off, not one stack per request.
 */
export class StoreCoolOff {
  private until = 0;

  constructor(private readonly warn: (message: string) => void) {}

  /** Whether requests skip the store for now. */
  skipping(now = Date.now()): boolean {
    return now < this.until;
  }

  failed(where: string, error: unknown, now = Date.now()): void {
    const quiet = this.skipping(now);

    this.until = now + STORE_COOL_OFF_MS;

    if (quiet) return;

    const reason = error instanceof Error ? error.message : String(error);

    this.warn(
      `${where}: the cache store failed (${reason}); serving without it for ${STORE_COOL_OFF_MS / 1000} s`,
    );
  }
}
