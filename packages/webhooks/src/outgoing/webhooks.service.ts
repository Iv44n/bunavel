import { inject } from '@bunavel/core';
import { Outbox, type OutboxTransactionLike } from '@bunavel/outbox';
import { InvalidWebhookMessageError, WebhooksConfigError } from '../errors';
import { WEBHOOKS_OPTIONS } from '../webhooks.constants';
import { WebhookWorker } from './webhook-worker';

/** What `dispatch()` takes. */
export interface WebhookMessageInput<D = unknown> {
  /** One of `eventTypes`. */
  type: string;
  /** Whose endpoints receive it. */
  tenant: string;
  /** The payload's `data`; serialized when dispatch() runs. */
  data: D;
  /** Your own message id (at most 64 characters, no "."): the `webhook-id`. Default `msg_<uuidv7>`. */
  id?: string;
}

/** @internal The outbox payload of one dispatched message. */
export interface DispatchPayload {
  id: string;
  type: string;
  tenant: string;
  body: string;
  createdAt: number;
}

const TYPE = /^[A-Za-z0-9_.:-]{1,191}$/;
const ID = /^[A-Za-z0-9_:-]{1,64}$/;

/**
 * Sending: `inject(Webhooks)`.
 *
 *   await sql.begin(async (tx) => {
 *     await tx`update orders set status = 'shipped' where id = ${id}`;
 *     await webhooks.dispatch(tx, { type: 'order.shipped', tenant: order.partnerId, data: order });
 *   });
 *
 * The message is an outbox row in your transaction: rolled back, nothing is ever sent;
 * committed, the relay fans it out to every enabled endpoint of the tenant subscribed to the
 * type, and the worker delivers each one.
 */
export class Webhooks {
  private readonly options = inject(WEBHOOKS_OPTIONS);
  private readonly outbox = inject(Outbox, { optional: true });
  private readonly worker = inject(WebhookWorker);

  onModuleInit(): void {
    if (this.options.outgoing && !this.outbox)
      throw new WebhooksConfigError(
        'WebhooksModule: outgoing webhooks travel through the outbox: register OutboxModule from @bunavel/outbox, or set outgoing: false',
      );
  }

  /** Write the message in `tx` (a `sql.begin()` handle, or a Drizzle/Prisma transaction on Bun.sql). Resolves its id. */
  async dispatch<D>(
    tx: OutboxTransactionLike,
    message: WebhookMessageInput<D>,
  ): Promise<{ id: string }> {
    const outbox = this.outbox;

    if (!this.options.outgoing)
      throw new WebhooksConfigError(
        'Webhooks.dispatch: outgoing webhooks are off (outgoing: false)',
      );

    if (!outbox)
      throw new WebhooksConfigError('Webhooks.dispatch needs OutboxModule from @bunavel/outbox');

    const payload = this.build(message);

    await outbox.add(tx, { topic: this.options.topic, id: payload.id, payload });

    return { id: payload.id };
  }

  /** Wake the relay and the worker now instead of at their next poll (call after commit). */
  notify(): void {
    this.outbox?.notify();
    this.worker.notify();
  }

  private build(message: WebhookMessageInput): DispatchPayload {
    if (typeof message !== 'object' || message === null)
      throw new InvalidWebhookMessageError('dispatch() needs { type, tenant, data }');

    const { type, tenant, data } = message;
    const known = this.options.eventTypes;

    if (typeof type !== 'string' || !TYPE.test(type) || (known.size > 0 && !known.has(type)))
      throw new InvalidWebhookMessageError(
        `unknown webhook type "${String(type)}"${known.size > 0 ? `; eventTypes are ${[...known].join(', ')}` : ''}`,
      );

    if (typeof tenant !== 'string' || tenant === '' || tenant.length > 191)
      throw new InvalidWebhookMessageError('tenant must be a string of 1 to 191 characters');

    const id = message.id ?? `msg_${Bun.randomUUIDv7().replaceAll('-', '')}`;

    if (typeof id !== 'string' || !ID.test(id))
      throw new InvalidWebhookMessageError('id must be 1 to 64 letters, digits, _ : or -');

    const now = Date.now();
    const body = JSON.stringify({ type, timestamp: new Date(now).toISOString(), data });

    if (data === undefined || body === undefined)
      throw new InvalidWebhookMessageError(
        `the data of "${type}" can't be serialized to JSON; use null for none`,
      );

    const size = Buffer.byteLength(body);

    if (size > this.options.delivery.maxPayloadSize)
      throw new InvalidWebhookMessageError(
        `the body of "${type}" is ${size} bytes, over delivery.maxPayloadSize (${this.options.delivery.maxPayloadSize})`,
      );

    return { id, type, tenant, body, createdAt: now };
  }
}
