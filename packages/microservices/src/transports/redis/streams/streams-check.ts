import type { RedisClient } from 'bun';
import { RpcConnectionError } from '../../../exceptions/client.errors';

/** ms since a group's consumers last read past which it doesn't count as reading. */
const READING_IDLE = 60_000;

/** Times in all the groups are listed when one is destroyed while they are looked at. */
const RECHECKS = 3;
/** ms between two warnings about the groups of one stream. */
const WARN_INTERVAL = 60_000;
/** When each stream's groups were last warned about. */
const warned = new Map<string, number>();

/**
 * Checks a request pattern before a request: one consumer group reads its stream. With none,
 * nothing would answer it: the error says so, and names the likely cause when a server listens
 * on the pattern's pub/sub channel (one without `streams`). With several reading now, the
 * request would run in each: refused. A group nothing has read through lately (one left
 * behind by a renamed group) doesn't count, but is warned about. Resolves to whether the pass
 * lasts: not when several groups exist and none reads now (their servers may come back).
 */
export async function checkRoute(
  client: RedisClient,
  pattern: string,
  key: string,
  attempt = 1,
): Promise<boolean> {
  let groups: Array<Record<string, unknown>> = [];

  try {
    groups = ((await client.send('XINFO', ['GROUPS', key])) as typeof groups) ?? [];
  } catch (error) {
    // No stream yet: no group either.
    if (!/no such key/i.test(String((error as Error)?.message))) throw error;
  }

  if (groups.length === 1) return true;

  if (groups.length > 1) {
    const reading: string[] = [];
    const quiet: string[] = [];

    for (const group of groups) {
      const name = String(group.name);
      let consumers: Array<Record<string, unknown>>;

      try {
        consumers = ((await client.send('XINFO', ['CONSUMERS', key, name])) ??
          []) as typeof consumers;
      } catch (error) {
        // Destroyed since it was listed: look again.
        if (!/NOGROUP/.test(String((error as Error)?.message)) || attempt >= RECHECKS) throw error;

        return checkRoute(client, pattern, key, attempt + 1);
      }

      if (consumers.some((c) => Number(c.idle) < READING_IDLE)) reading.push(name);
      else quiet.push(name);
    }

    if (reading.length > 1)
      throw new RpcConnectionError(
        `REDIS: ${reading.length} consumer groups read "${pattern}", so a request would run in each: give the servers of one service one group`,
      );

    const names = quiet.map((g) => `"${g}"`).join(', ');
    const now = Date.now();

    if (now - (warned.get(key) ?? -Infinity) < WARN_INTERVAL) return reading.length > 0;

    warned.set(key, now);

    if (warned.size > 1000) warned.delete(warned.keys().next().value as string);

    console.warn(
      reading.length === 0
        ? `[bunavel] REDIS: none of the ${groups.length} consumer groups on the stream of "${pattern}" (${names}) read in the last ${READING_IDLE / 1000} s: the request waits for a server, and would run in each group whose servers read again (XGROUP DESTROY a group left behind)`
        : `[bunavel] REDIS: the stream of "${pattern}" also has group(s) ${names} that read nothing in the last ${READING_IDLE / 1000} s: requests go on, but a server reading through one again would run them too (XGROUP DESTROY a group left behind)`,
    );

    return reading.length > 0;
  }

  const numsub = (await client.send('PUBSUB', ['NUMSUB', pattern])) as unknown[];
  const listening = Number(numsub?.[1] ?? 0) > 0;

  throw new RpcConnectionError(
    `REDIS: no server reads the stream of "${pattern}"` +
      (listening
        ? `; a server listens on its pub/sub channel: it needs \`streams\` and wire: 'native', or this client leaves \`streams\` off`
        : ''),
  );
}
