import type { RequestContext } from '../interfaces/ctx.interface';

/** Requests whose response must go out uncompressed. */
const skipped = new WeakSet<object>();

/**
 * Sends this request's response uncompressed, whatever the compression middleware would do.
 * For a response that carries a secret (a CSRF token, session data) next to input an attacker
 * can influence: over HTTPS, compressing both together lets the attacker guess the secret from
 * the compressed size (BREACH). `csrfToken(ctx)` and `csrfField(ctx)` call it for you.
 */
export function skipCompression(ctx: RequestContext): void {
  skipped.add(ctx);
}

/** Whether skipCompression() was called for this request. @internal */
export const compressionSkipped = (ctx: object): boolean => skipped.has(ctx);
