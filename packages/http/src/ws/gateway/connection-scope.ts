import type { RequestScope } from '@bunavel/core';
import type { HeldScopes } from '../../http/compiler/held-scopes';
import type { WsClient } from '../client';

/**
 * Ends a closed connection's scope once the work its messages hold settles: work an abort
 * left running (an interceptor's next(), a @Timeout on the handler) and the scoped messages
 * still running when it closed. Capped as request scopes are (see HeldScopes), and close()
 * waits for it the same way. At once when nothing is held.
 */
export function endConnectionScope(
  held: HeldScopes,
  client: WsClient | undefined,
  scope: RequestScope | undefined,
): void {
  const calls = client?._held;

  if (!calls || calls.size === 0) {
    void scope?.end();

    return;
  }

  let left = calls.size;

  const end = () => {
    if (--left === 0) void scope?.end();
  };

  const after = scope ? 'ending its connection scope anyway' : 'no longer waiting for it';

  for (const ctx of calls) held.endWhenSettled(ctx, end, after);
}
