import type { RedisClient } from 'bun';
import { RpcConnectionError } from '../../../exceptions/client.errors';

/**
 * Checks a request pattern before its first request: exactly one consumer group reads its
 * stream. With none, nothing would answer it: the error says so, and names the likely cause
 * when a server listens on the pattern's pub/sub channel (one without `streams`). With
 * several, the request would run in each group.
 */
export async function checkRoute(client: RedisClient, pattern: string, key: string): Promise<void> {
  let groups: unknown[] = [];
  try {
    groups = ((await client.send('XINFO', ['GROUPS', key])) as unknown[]) ?? [];
  } catch (error) {
    // No stream yet: no group either.
    if (!/no such key/i.test(String((error as Error)?.message))) throw error;
  }
  if (groups.length === 1) return;
  if (groups.length > 1)
    throw new RpcConnectionError(
      `REDIS: ${groups.length} consumer groups read "${pattern}", so a request would run in each: give the servers of one service one group`,
    );
  const numsub = (await client.send('PUBSUB', ['NUMSUB', pattern])) as unknown[];
  const listening = Number(numsub?.[1] ?? 0) > 0;
  throw new RpcConnectionError(
    `REDIS: no server reads the stream of "${pattern}"` +
      (listening
        ? `; a server listens on its pub/sub channel: it needs \`streams\` and wire: 'native', or this client leaves \`streams\` off`
        : ''),
  );
}
