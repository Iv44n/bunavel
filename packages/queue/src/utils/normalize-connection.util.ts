import type { QueueConnectionOptions } from '../queue.types';

export function normalizeConnection(
  connection: string | QueueConnectionOptions | undefined,
): QueueConnectionOptions {
  if (connection === undefined) return {};

  if (typeof connection === 'string') return { url: connection };

  return connection;
}
