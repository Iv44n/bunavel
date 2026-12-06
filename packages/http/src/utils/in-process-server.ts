import type { Server } from 'bun';

/**
 * Stand-in for the Bun server during app.handle(): no client address, upgrades
 * decline, per-request timeouts are no-ops (there's no socket to time out), and
 * nothing is subscribed to publish to.
 */
export const inProcessServer = {
  requestIP: () => null,
  upgrade: () => false,
  timeout: () => {},
  publish: () => 0,
  subscriberCount: () => 0,
  pendingRequests: 0,
  pendingWebSockets: 0,
} satisfies Pick<
  Server<unknown>,
  | 'requestIP'
  | 'upgrade'
  | 'timeout'
  | 'publish'
  | 'subscriberCount'
  | 'pendingRequests'
  | 'pendingWebSockets'
> as unknown as Server<unknown>;
