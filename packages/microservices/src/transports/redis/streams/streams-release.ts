import type { RedisClient } from 'bun';
import type { ReadEntry } from './streams-read';

/**
 * Hands held entries the server won't run (it is stopping) to whichever server reclaims next:
 * claimed by this consumer as already idle `idle` ms, with their delivery count set back to 0
 * (they never ran), so the next pass of any server's reclaimer takes them as a first delivery.
 * Waits at most `within` ms (with Redis gone, they are reclaimed after claimIdle anyway).
 */
export async function releaseHeld(
  client: RedisClient | undefined,
  group: string,
  consumer: string,
  entries: readonly ReadEntry[],
  idle: number,
  within: number,
): Promise<void> {
  const cap = new Promise<void>((done) => setTimeout(done, within).unref?.());

  await Promise.race([release(client, group, consumer, entries, idle), cap]);
}

async function release(
  client: RedisClient | undefined,
  group: string,
  consumer: string,
  entries: readonly ReadEntry[],
  idle: number,
): Promise<void> {
  const byKey = new Map<string, string[]>();

  for (const { key, id } of entries) byKey.set(key, [...(byKey.get(key) ?? []), id]);

  for (const [key, ids] of byKey)
    await client
      ?.send('XCLAIM', [
        key,
        group,
        consumer,
        '0',
        ...ids,
        'IDLE',
        String(idle),
        'RETRYCOUNT',
        '0',
        'JUSTID',
      ])
      .catch(() => {});
}
