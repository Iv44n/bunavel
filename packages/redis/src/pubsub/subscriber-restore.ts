import type { RedisClient } from 'bun';
import type { PubSubLogger } from '../interfaces/pubsub-logger.interface';
import type { ChannelListeners } from './channel-listeners';
import type { InflightCommands } from './inflight-commands';
import { watchRefusals } from './refused-channels';

/** What a restore after a reconnect reads and changes of its RedisPubSub. */
export interface RestoreState {
  /** Channels SUBSCRIBEd on the subscriber connection. */
  readonly subscribed: Set<string>;
  readonly listeners: ChannelListeners;
  readonly inflight: InflightCommands;
  readonly logger: () => PubSubLogger;
  readonly closed: () => boolean;
  /** Runs a subscription change after those in progress. */
  readonly serial: (fn: () => Promise<void>) => Promise<void>;
}

/**
 * Follows Bun's restore of `sub`'s channels after a reconnect. Bun has sent their SUBSCRIBE
 * again, but `onconnect` comes before the replies: a PING sent now is answered after them. A
 * channel the server refused meanwhile (Bun warns, naming it) is dropped and logged, so a later
 * `subscribe()` sends it again; see ownRefusals() for telling this connection's refusals from
 * another client's. Resolves once the restore is over, either way.
 */
export async function followRestore(sub: RedisClient, state: RestoreState): Promise<void> {
  const refused = new Map<string, string>();
  const stop = watchRefusals((channel, reason) => {
    if (state.subscribed.has(channel)) refused.set(channel, reason);
  });

  try {
    await state.inflight.untilClosed(sub.ping());
    // Bun emits its warning on a later tick than the reply it comes from.
    await new Promise((resolve) => setImmediate(resolve));

    if (refused.size > 0 && !state.closed())
      await state.serial(async () => drop(sub, state, await ownRefusals(sub, state, refused)));
  } catch {
    // A connection that closed again: the next reconnect restores.
  } finally {
    stop();
  }
}

/**
 * The warned channels this connection was refused. Bun's warning names only the channel, and
 * comes from any client in the process: another one's refusal of the same name may land in this
 * restore. So the server is asked how many channels this connection has (`CLIENT INFO`'s `sub=`):
 * none missing, none dropped; as many missing as warned, all of them; more warned than missing,
 * those nobody is subscribed to (`PUBSUB NUMSUB`), if that settles it. When the server refuses
 * `CLIENT INFO` (an ACL), every warned channel is taken as this connection's.
 */
async function ownRefusals(
  sub: RedisClient,
  state: RestoreState,
  warned: Map<string, string>,
): Promise<Map<string, string>> {
  const candidates = [...warned].filter(([channel]) => state.subscribed.has(channel));
  const count = await subscriptions(sub, state);

  if (candidates.length === 0 || count === undefined) return new Map(candidates);

  const missing = state.subscribed.size - count;

  if (missing <= 0) return new Map();

  if (candidates.length <= missing) return new Map(candidates);

  const unheard: [string, string][] = [];

  for (const candidate of candidates)
    if ((await listeners(sub, state, candidate[0])) === 0) unheard.push(candidate);

  if (unheard.length === missing) return new Map(unheard);

  state
    .logger()
    .warn(
      `${missing} channel(s) were refused when the subscriber reconnected, among ${candidates.map(([c]) => `"${c}"`).join(', ')}; ` +
        'other clients were refused the same names, so none is dropped',
    );

  return new Map();
}

/** How many channels `sub` has on the server, or undefined if it won't say. */
async function subscriptions(sub: RedisClient, state: RestoreState): Promise<number | undefined> {
  try {
    const info = String(await state.inflight.untilClosed(sub.send('CLIENT', ['INFO'])));
    const count = /(?:^|\s)sub=(\d+)/.exec(info)?.[1];

    return count === undefined ? undefined : Number(count);
  } catch {
    return undefined;
  }
}

/** Subscribers of `channel` across the server, or undefined if it won't say. */
async function listeners(
  sub: RedisClient,
  state: RestoreState,
  channel: string,
): Promise<number | undefined> {
  try {
    const reply = await state.inflight.untilClosed(sub.send('PUBSUB', ['NUMSUB', channel]));

    return Array.isArray(reply) ? Number(reply[1]) : undefined;
  } catch {
    return undefined;
  }
}

function drop(sub: RedisClient, state: RestoreState, refused: Map<string, string>): void {
  for (const [channel, reason] of refused) {
    state.subscribed.delete(channel);
    state.listeners.unsubscribed(channel);
    // Drops Bun's listener too, so the next reconnect doesn't try the channel again.
    sub.unsubscribe(channel).catch(() => {});
    state
      .logger()
      .error(
        `channel "${channel}" was refused when the subscriber reconnected (${reason}); subscribe to it again to retry`,
        new Error(reason),
      );
  }
}
