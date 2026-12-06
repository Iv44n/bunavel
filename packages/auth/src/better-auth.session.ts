import type { RequestContext } from '@bunavel/http';
import { SESSION } from './auth.constants';
import type { BetterAuthSession } from './auth.types';

/** The Better Auth session for this request (activeOrganizationId, impersonatedBy, ...), once ctx.user is resolved. */
export function currentSession<S = BetterAuthSession>(ctx: RequestContext): S | undefined {
  return ctx.state.get(SESSION) as S | undefined;
}
