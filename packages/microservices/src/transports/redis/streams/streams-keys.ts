import type { RedisClient } from 'bun';
import type { RedisStreamsOptions } from '../../../interfaces/microservice-options.interface';
import type { TextCodec } from '../../../interfaces/codec.interface';
import type { WireOptions } from '../../../interfaces/wire-options.interface';
import { textCodec } from '../../../wire/codec-io';
import { resolveWire, type ResolvedWire } from '../../../wire/resolve-wire';
import { WireOptionsError } from '../../../wire/wire-options.error';

/**
 * Redis Streams on the native wire: requests and events go in a stream per pattern, read by
 * consumer groups (each request handled by one server of a group); replies come back over
 * pub/sub, on a channel of the requesting client's own.
 *
 *   <prefix>:{<route>}:in    the pattern's stream (the route in a hash tag)
 *   <prefix>:{<route>}:dead  entries given up after `maxDeliveries`
 *   <prefix>:r:<client id>   a client's reply channel (pub/sub)
 *   <prefix>:c:<server id>   a server's control channel (pub/sub): credit and cancels of
 *                            the streamed replies it sends, told to clients in `flow`
 *
 * An entry's fields: `v` (the wire version), `k` (`req` or `evt`), `id`, `d` (the codec's
 * encoding of `{ pattern, data, credit? }`), and for a request `r` (its reply channel) and
 * `t` (its client's timeout in ms, when it has one; its age comes from the entry id). Servers
 * still read `x`, an absolute deadline in ms since the epoch, from older clients.
 */
export const STREAMS_VERSION = '1';
export const DEFAULT_STREAMS_PREFIX = 'bv';
export const DEFAULT_STREAMS_GROUP = 'bunavel';
export const DEFAULT_STREAMS_MAX_LENGTH = 100_000;
/** ms a server's read blocks for (it stays under a client's idleTimeout). */
export const DEFAULT_STREAMS_BLOCK = 2000;
/** Entries a server reads at once, and holds in flight at most. */
export const DEFAULT_STREAMS_COUNT = 64;
/** Deliveries of an entry before it goes to the dead stream. */
export const DEFAULT_STREAMS_MAX_DELIVERIES = 5;
/** ms an entry stays pending before another server takes it over (past the longest handler). */
export const DEFAULT_STREAMS_CLAIM_IDLE = 60_000;
/** ms between a server's passes over its pending entries (jittered). */
export const DEFAULT_STREAMS_CLAIM_INTERVAL = 30_000;

/** The `streams` option, its defaults filled in. */
export interface StreamsConfig {
  prefix: string;
  group: string;
  maxLength: number;
  block: number;
  count: number;
  maxDeliveries: number;
  claimIdle: number;
  claimInterval: number;
}

export function streamsConfig(option: boolean | RedisStreamsOptions | undefined): StreamsConfig {
  const o = typeof option === 'object' && option !== null ? option : {};

  return {
    prefix: o.prefix ?? DEFAULT_STREAMS_PREFIX,
    group: o.group ?? DEFAULT_STREAMS_GROUP,
    maxLength: o.maxLength ?? DEFAULT_STREAMS_MAX_LENGTH,
    block: o.block ?? DEFAULT_STREAMS_BLOCK,
    count: o.count ?? DEFAULT_STREAMS_COUNT,
    maxDeliveries: o.maxDeliveries ?? DEFAULT_STREAMS_MAX_DELIVERIES,
    claimIdle: o.claimIdle ?? DEFAULT_STREAMS_CLAIM_IDLE,
    claimInterval: o.claimInterval ?? DEFAULT_STREAMS_CLAIM_INTERVAL,
  };
}

export const streamKey = (prefix: string, route: string): string => `${prefix}:{${route}}:in`;
export const deadKey = (prefix: string, route: string): string => `${prefix}:{${route}}:dead`;
export const replyChannelOf = (prefix: string, clientId: string): string =>
  `${prefix}:r:${clientId}`;
export const controlChannelOf = (prefix: string, serverId: string): string =>
  `${prefix}:c:${serverId}`;
/** Whether a server may publish replies on `channel`: a client reply channel under `prefix`. */
export const isReplyChannel = (prefix: string, channel: unknown): channel is string =>
  typeof channel === 'string' &&
  channel.startsWith(`${prefix}:r:`) &&
  channel.length > prefix.length + 3;

/** An entry's fields, as a record (the last of a repeated field wins). */
export function fieldsOf(raw: unknown): Record<string, string> {
  // No prototype: a field named `__proto__` is kept, and none reads as an inherited one.
  const out: Record<string, string> = Object.create(null);

  if (!Array.isArray(raw)) return out;

  for (let i = 0; i + 1 < raw.length; i += 2) out[String(raw[i])] = String(raw[i + 1]);

  return out;
}

/**
 * Throws when Redis runs as a Cluster: Bun's Redis client doesn't support it, and a stream is
 * a key (pub/sub, broadcast, limps along; keys would answer MOVED).
 */
export async function refuseCluster(client: RedisClient): Promise<void> {
  const info = String(await client.send('INFO', ['cluster']));

  if (/cluster_enabled:1/.test(info))
    throw new WireOptionsError(
      "REDIS: `streams` needs a non-clustered Redis (Bun's Redis client doesn't support Redis Cluster); leave `streams` off to use pub/sub",
    );
}

/** The wire of a streams transport: the native one, with a text codec (entries are text). */
export function streamsWire(wire: WireOptions<TextCodec>): ResolvedWire & { codec: TextCodec } {
  const resolved = resolveWire({ wire: 'native', ...wire }, 'REDIS');

  if (resolved.wire !== 'native')
    throw new WireOptionsError("REDIS: `streams` needs wire: 'native'");

  return { wire: resolved.wire, codec: textCodec(resolved, 'REDIS') };
}

/**
 * Whether Redis has XACKDEL (8.2+): acking deletes the entry too, so a handled entry leaves the
 * stream at once and the `maxLength` cap only bites on a real backlog.
 */
export async function hasAckDel(client: RedisClient): Promise<boolean> {
  const info = String(await client.send('INFO', ['server']));
  const [major = 0, minor = 0] = (/redis_version:(\d+)\.(\d+)/.exec(info) ?? [])
    .slice(1)
    .map(Number);

  return major > 8 || (major === 8 && minor >= 2);
}

/**
 * Acks entries `ids` of `key` for `group`, deleting them with XACKDEL where Redis has it.
 * ACKED: an entry is deleted only once every group on the stream has read and acked it (the
 * default, KEEPREF, would delete it from under another service's group still to read it).
 */
export const ackEntry = (
  client: RedisClient,
  ackDel: boolean,
  key: string,
  group: string,
  ...ids: string[]
): Promise<unknown> =>
  ackDel
    ? client.send('XACKDEL', [key, group, 'ACKED', 'IDS', String(ids.length), ...ids])
    : client.send('XACK', [key, group, ...ids]);

/** Orders two stream entry ids (`<ms>-<seq>`): negative, zero or positive. */
export function compareIds(a: string, b: string): number {
  const [am = 0n, as = 0n] = a.split('-').map((part) => (/^\d+$/.test(part) ? BigInt(part) : 0n));
  const [bm = 0n, bs = 0n] = b.split('-').map((part) => (/^\d+$/.test(part) ? BigInt(part) : 0n));

  if (am !== bm) return am < bm ? -1 : 1;

  return as === bs ? 0 : as < bs ? -1 : 1;
}
