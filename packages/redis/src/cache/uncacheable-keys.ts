import { UNCACHEABLE_FOR_MS, UNCACHEABLE_MAX_KEYS } from '../redis.constants';

/**
 * Route keys whose last response couldn't be cached (private, too large, a stream...),
 * for a short while: their requests skip the cache instead of queueing behind one another
 * in wrap(). Bounded: the oldest is forgotten first.
 */
export class UncacheableKeys {
  // Map keeps insertion order and add() re-inserts, so the first key is the oldest.
  private readonly until = new Map<string, number>();

  has(key: string, now = Date.now()): boolean {
    const at = this.until.get(key);

    if (at === undefined) return false;

    if (at > now) return true;

    this.until.delete(key);

    return false;
  }

  add(key: string, now = Date.now()): void {
    this.until.delete(key);
    this.until.set(key, now + UNCACHEABLE_FOR_MS);

    if (this.until.size > UNCACHEABLE_MAX_KEYS) {
      const oldest = this.until.keys().next().value;

      if (oldest !== undefined) this.until.delete(oldest);
    }
  }
}
