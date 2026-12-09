import { ForbiddenException } from '../exceptions/http-exceptions';

/** Why a request failed the CSRF check. */
export type CsrfFailure =
  | 'cross-origin'
  | 'same-site'
  | 'null-origin'
  | 'token-missing'
  | 'token-mismatch'
  | 'token-invalid';

const MESSAGES: Record<CsrfFailure, string> = {
  'cross-origin': 'CSRF check failed: cross-origin request',
  'same-site': 'CSRF check failed: request from another origin of the same site',
  'null-origin': 'CSRF check failed: request from an opaque origin',
  'token-missing': 'CSRF check failed: token missing',
  'token-mismatch': "CSRF check failed: token doesn't match the cookie",
  'token-invalid': 'CSRF check failed: token invalid or expired',
};

/** A 403 for a request that failed the CSRF check; `reason` says which part. */
export class CsrfException extends ForbiddenException {
  constructor(readonly reason: CsrfFailure) {
    // The reason goes in the JSON body too, so a client can tell a stale token from a bug.
    super({ message: MESSAGES[reason], reason });
  }
}
