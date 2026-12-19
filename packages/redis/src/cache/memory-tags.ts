import type { CacheTagKeys } from '../interfaces/cache-store.interface';

/** How long a tag's last invalidation is remembered for stamps (see sweep()). */
const VERSION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * MemoryStore's tags: the keys under each tag, the tags of each key (so a key deleted or
 * written again leaves them), and each tag's last invalidation, for stamps.
 */
export class MemoryTags {
  private readonly members = new Map<string, Set<string>>();
  private readonly ofKey = new Map<string, Set<string>>();
  // A unique token per invalidation: a stamp never matches a later invalidation's.
  private readonly versions = new Map<string, { token: string; at: number }>();
  private lastSweep = 0;

  link(key: string, tags: readonly CacheTagKeys[]): void {
    if (tags.length === 0) return;

    let own = this.ofKey.get(key);

    if (!own) this.ofKey.set(key, (own = new Set()));

    for (const tag of tags) {
      let keys = this.members.get(tag.members);

      if (!keys) this.members.set(tag.members, (keys = new Set()));

      keys.add(key);
      own.add(tag.members);
    }
  }

  /** Takes the key out of its tags. */
  unlink(key: string): void {
    const own = this.ofKey.get(key);

    if (!own) return;

    this.ofKey.delete(key);

    for (const tag of own) {
      const keys = this.members.get(tag);

      keys?.delete(key);

      if (keys?.size === 0) this.members.delete(tag);
    }
  }

  stamp(tags: readonly CacheTagKeys[], now = Date.now()): string {
    return tags.map((t) => this.token(t.version, now)).join(',');
  }

  /** A tag's last invalidation token; one older than a day is forgotten as it is read. */
  private token(version: string, now: number): string {
    const v = this.versions.get(version);

    if (v === undefined) return '';

    if (now - v.at > VERSION_TTL_MS) {
      this.versions.delete(version);

      return '';
    }

    return v.token;
  }

  /** Records an invalidation of each tag; returns the keys they held (still linked). */
  invalidate(tags: readonly CacheTagKeys[]): string[] {
    const keys = new Set<string>();
    const at = Date.now();

    // Old tokens go even when the store's periodic sweep is off: at most once a minute.
    if (at - this.lastSweep > 60_000) this.sweep(at);

    for (const tag of tags) {
      this.versions.set(tag.version, { token: crypto.randomUUID(), at });

      for (const key of this.members.get(tag.members) ?? []) keys.add(key);
    }

    return [...keys];
  }

  /**
   * Forgets invalidations older than a day: a stamp taken before one and checked more than a
   * day later (a computation that long) could miss it.
   */
  sweep(now: number): void {
    this.lastSweep = now;

    for (const [tag, v] of this.versions) {
      if (now - v.at > VERSION_TTL_MS) this.versions.delete(tag);
    }
  }
}
