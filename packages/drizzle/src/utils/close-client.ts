import type { Database } from 'bun:sqlite';
import type { SQL } from 'bun';
import { clientKind } from './client-kind';

/** Closes a client the module owns: Bun.sql waits up to `timeout` seconds for queries. */
export async function closeClient(client: unknown, timeout: number): Promise<void> {
  const kind = clientKind(client);

  if (kind === 'bun-sqlite') return (client as Database).close();

  if (kind !== 'other') return (client as SQL).close({ timeout });

  const close = (client as { close?: () => unknown } | undefined)?.close;

  if (typeof close === 'function') await close.call(client);
}
