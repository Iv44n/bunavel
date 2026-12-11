import { RpcConnectionError } from '../../exceptions/client.errors';
import { publishError, type NatsConnection, type NatsHeaders } from './nats-connection';
import type { Encoded, Held, Pending } from './nats-held';

/**
 * Publishes what was held while disconnected, in order: a request through `publishRequest`,
 * an event at once, resolved then (with `confirm`, once the connection has flushed).
 */
export function publishHeld(
  nc: NatsConnection,
  items: Held[],
  publishRequest: (entry: Pending) => void,
  headersOf: (message: Encoded) => NatsHeaders | undefined,
  confirm: boolean,
): void {
  const events: Array<{ resolve(): void; reject(error: Error): void }> = [];

  for (const item of items) {
    if (item.kind === 'request') {
      publishRequest(item.entry);
      continue;
    }

    try {
      nc.publish(item.message.pattern, item.message.body, {
        headers: headersOf(item.message),
      });

      if (confirm) events.push(item);
      else item.resolve();
    } catch (error) {
      item.reject(publishError(error));
    }
  }

  if (events.length)
    nc.flush().then(
      () => events.forEach((e) => e.resolve()),
      (error: unknown) => events.forEach((e) => e.reject(publishError(error))),
    );
}

/** After a reconnect: fails the requests published before the drop (their replies may be lost). */
export function failSent(pending: Map<string, Pending>): void {
  const lost = new RpcConnectionError(
    'The NATS connection was lost; the reply may have been missed',
  );

  for (const [id, entry] of pending) {
    if (!entry.sent) continue;

    pending.delete(id);
    entry.handler.fail(lost);
  }
}
