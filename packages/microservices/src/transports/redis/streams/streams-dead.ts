import type { RedisClient } from 'bun';
import type { ServerLogger } from '../../../server/microservice-server';
import { ackEntry, deadKey, type StreamsConfig } from './streams-keys';

/** An error from a command the Redis user's ACL refuses. */
export const isRefused = (error: unknown): boolean =>
  String((error as Error)?.message ?? error).startsWith('NOPERM');

/** What moving entries to the dead stream needs of the reclaimer. */
export interface DeadContext {
  client: RedisClient;
  config: StreamsConfig;
  consumer: string;
  /** Redis has XACKDEL: a moved entry leaves the stream as it is acked. */
  ackDel: boolean;
  logger: ServerLogger;
}

/**
 * Moves entries out of deliveries (id → deliveries) to the pattern's dead stream. Claimed
 * first, as JUSTID (deliveries stay), so of two servers looking at once only one moves each;
 * an XCLAIM the ACL refuses goes to `refused`. One entry the dead stream refuses (out of
 * memory, an ACL) doesn't hold up the others: a pass's failures are logged once, counted.
 */
export async function moveDead(
  ctx: DeadContext,
  key: string,
  route: string,
  spent: Map<string, number>,
  refused: (error: unknown) => void,
): Promise<void> {
  const { client, config, consumer, logger } = ctx;
  const { group, claimIdle, maxDeliveries } = config;
  let ids: Array<string | null> | null;

  try {
    ids = (await client.send('XCLAIM', [
      key,
      group,
      consumer,
      String(claimIdle),
      ...spent.keys(),
      'JUSTID',
    ])) as Array<string | null> | null;
  } catch (error) {
    if (!isRefused(error)) throw error;

    return refused(error);
  }

  let failed = 0;
  let first: { id: string; error: unknown } | undefined;

  for (const claimed of ids ?? []) {
    if (claimed === null) continue;

    const id = String(claimed);
    const deliveries = spent.get(id) ?? maxDeliveries;

    try {
      // One deleted meanwhile (trimmed) is acked quietly.
      if (await deadLetter(ctx, key, route, id, deliveries))
        logger.warn(
          `REDIS: entry ${id} of "${key}" was delivered ${deliveries} times (maxDeliveries ${maxDeliveries}): moved to its dead stream`,
        );
    } catch (error) {
      failed++;
      first ??= { id, error };
    }
  }

  if (first)
    logger.error(
      `REDIS: could not move ${failed} ${failed === 1 ? 'entry' : 'entries'} of "${key}" to its dead stream (first: ${first.id})`,
      first.error,
    );
}

/**
 * Copies an entry to the pattern's `:dead` stream, with where it came from and how often it
 * was delivered, and acks it. Resolves to whether it was copied: one deleted from the stream
 * meanwhile (trimmed) is only acked.
 */
async function deadLetter(
  { client, config, ackDel }: DeadContext,
  key: string,
  route: string,
  id: string,
  deliveries: number,
): Promise<boolean> {
  const { group, maxLength, prefix } = config;
  const entries = (await client.send('XRANGE', [key, id, id])) as Array<[string, unknown]> | null;
  const fields = entries?.[0]?.[1];
  const copied = Array.isArray(fields);

  if (copied) {
    const extra = ['dead-from', key, 'dead-id', id, 'deliveries', String(deliveries)];

    await client.send('XADD', [
      deadKey(prefix, route),
      'MAXLEN',
      '~',
      String(maxLength),
      '*',
      ...fields.map(String),
      ...extra,
    ]);
  }

  await ackEntry(client, ackDel, key, group, id);

  return copied;
}
