import type { SQL } from 'bun';
import { assertSameMessage } from '../../errors';
import type { MessageRow } from '../../interfaces/store.interface';
import { changed } from './delivery-queries';
import type { WebhookDialectName, WebhookTables } from './schema';

/**
 * The fan-out's write: the message once, then one pending delivery per endpoint, each
 * ignored when it exists. The stored message is read back and compared, so an id reused for
 * another tenant, type or body fails (WebhookMessageConflictError) instead of sending the
 * first message's body.
 */
export async function insertDeliveries(
  sql: SQL,
  dialect: WebhookDialectName,
  t: WebhookTables,
  message: MessageRow,
  endpointIds: readonly string[],
  now: number,
): Promise<number> {
  const m = sql(t.messages);
  const d = sql(t.deliveries);
  const msg = {
    id: message.id,
    tenant: message.tenant,
    type: message.type,
    body: message.body,
    created_at: message.createdAt,
  };

  if (dialect === 'mysql') await sql`insert ignore into ${m} ${sql(msg)}`;
  else await sql`insert into ${m} ${sql(msg)} on conflict (id) do nothing`;

  const [stored] = await sql<Array<{ tenant: string; type: string; body: string }>>`
    select tenant, type, body from ${m} where id = ${message.id}`;

  assertSameMessage(stored, message);
  let created = 0;

  for (const endpointId of endpointIds) {
    const row = {
      id: `dlv_${Bun.randomUUIDv7().replaceAll('-', '')}`,
      message_id: message.id,
      endpoint_id: endpointId,
      tenant: message.tenant,
      type: message.type,
      status: 'pending',
      attempts: 0,
      next_attempt_at: now,
      created_at: now,
      updated_at: now,
    };
    const r =
      dialect === 'mysql'
        ? await sql`insert ignore into ${d} ${sql(row)}`
        : await sql`insert into ${d} ${sql(row)} on conflict (message_id, endpoint_id) do nothing`;

    created += changed(r);
  }

  // Again, in case a concurrent prune deleted the message before these deliveries existed.
  if (dialect === 'mysql') await sql`insert ignore into ${m} ${sql(msg)}`;
  else await sql`insert into ${m} ${sql(msg)} on conflict (id) do nothing`;

  return created;
}
