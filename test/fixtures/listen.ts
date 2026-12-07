/**
 * Where test servers listen: 127.0.0.1, not the default '*'.
 *
 * On macOS a '*' bind (Bun's default, dual-stack) can share its port with another process's
 * bind on 127.0.0.1 or [::1]. A client that connects to that loopback address, or to
 * `server.url` ('localhost'), then reaches the other process: an empty reply, another app's
 * 404, a refused upgrade. A 127.0.0.1 bind can't share its port that way, and `server.url`
 * then names 127.0.0.1 itself.
 */
import type { Server } from 'bun';
import type { Application, ListenOptions } from 'bunavel';

export const LOOPBACK = '127.0.0.1';

/** `app.listen()` on 127.0.0.1 and a free port (unless `options` names one). */
export function listenLocal(
  app: Application,
  options: ListenOptions = {},
): Promise<Server<unknown>> {
  return app.listen({ port: 0, ...options, hostname: LOOPBACK });
}

/** `Bun.serve()` on 127.0.0.1 and a free port (unless `options` names one), for stub servers. */
export function serveLocal(options: Parameters<typeof Bun.serve>[0]): Server<unknown> {
  return Bun.serve({ port: 0, ...options, hostname: LOOPBACK } as Parameters<typeof Bun.serve>[0]);
}
