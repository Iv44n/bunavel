import type { SQL } from 'bun';
import type { EndpointPatch, SecretPair } from '../../interfaces/store.interface';
import { changed } from './delivery-queries';
import { patchColumns } from './rows';
import type { WebhookTables } from './schema';

/** The conditional endpoint writes (compare and swap) of the SQL store. */

export async function updateEndpointIf(
  sql: SQL,
  t: WebhookTables,
  id: string,
  expected: { failingSince: number | null; enabled?: boolean; pausedUntil?: number | null },
  patch: EndpointPatch,
): Promise<boolean> {
  const since =
    expected.failingSince === null
      ? sql`failing_since is null`
      : sql`failing_since = ${expected.failingSince}`;
  const enabled =
    expected.enabled === undefined ? sql`` : sql`and enabled = ${expected.enabled ? 1 : 0}`;
  const paused =
    expected.pausedUntil === undefined
      ? sql``
      : expected.pausedUntil === null
        ? sql`and paused_until is null`
        : sql`and paused_until = ${expected.pausedUntil}`;
  const r = await sql`
    update ${sql(t.endpoints)} set ${sql(patchColumns(patch))}
     where id = ${id} and ${since} ${enabled} ${paused}`;

  return changed(r) > 0;
}

export async function swapSecrets(
  sql: SQL,
  t: WebhookTables,
  id: string,
  expected: SecretPair,
  next: SecretPair,
): Promise<boolean> {
  const prev =
    expected.previousSecret === null
      ? sql`previous_secret is null`
      : sql`previous_secret = ${expected.previousSecret}`;
  const r = await sql`
    update ${sql(t.endpoints)}
       set secret = ${next.secret}, previous_secret = ${next.previousSecret}
     where id = ${id} and secret = ${expected.secret} and ${prev}`;

  return changed(r) > 0;
}
