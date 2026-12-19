import { UnauthorizedException } from '@bunavel/http';
import type { AuthContext } from '../auth.types';
import type { Authenticator } from '../authenticator';
import { asRequestContext } from './as-request-context.util';

/** The error for a request with no user: the authenticator's challenge, else a plain 401. @internal */
export function unauthorized(authenticator: Authenticator, ctx: AuthContext): Error {
  return authenticator.challenge?.(asRequestContext(ctx)) ?? new UnauthorizedException();
}
