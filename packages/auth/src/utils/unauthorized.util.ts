import { UnauthorizedException, type RequestContext } from '@bunavel/http';
import type { Authenticator } from '../authenticator';

/** The error for a request with no user: the authenticator's challenge, else a plain 401. @internal */
export function unauthorized(authenticator: Authenticator, ctx: RequestContext): Error {
  return authenticator.challenge?.(ctx) ?? new UnauthorizedException();
}
