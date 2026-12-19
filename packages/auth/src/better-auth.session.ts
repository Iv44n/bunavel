import { SESSION } from './auth.constants';
import type { AuthContext, BetterAuthSession } from './auth.types';

/**
 * The Better Auth session for this request (activeOrganizationId, impersonatedBy, ...), once
 * ctx.user is resolved. On a gateway message: its connection's, while that user is.
 */
export function currentSession<S = BetterAuthSession>(ctx: AuthContext): S | undefined {
  return ctx.state.get(SESSION) as S | undefined;
}
