import { timingSafeEqual } from 'node:crypto';
import { WebhookVerificationError } from '../errors';
import type {
  IncomingWebhookRequest,
  SchemeContext,
  SchemeVerification,
} from '../interfaces/receiver.interface';
import { hmac, utf8 } from '../utils/bytes';
import type { VerificationFailureReason } from '../webhooks.types';

/**
 * How a sender signs its webhooks. Extend it for a provider the built-in `standard`,
 * `stripe` and `github` schemes don't cover:
 *
 *   class AcmeScheme extends WebhookSignatureScheme {
 *     verify({ headers, body }, keys) {
 *       const sent = headers.get('x-acme-signature') ?? this.fail('missing-header');
 *       const ok = keys.some((k) => WebhookSignatureScheme.matches(sent, hex(hmac('sha256', k, body))));
 *       if (!ok) this.fail('invalid-signature');
 *       return {};
 *     }
 *     idFromPayload(payload) { return (payload as { id?: string }).id; }
 *   }
 */
export abstract class WebhookSignatureScheme {
  /** Check the signature over the raw body; throw (`this.fail(reason)`) if it doesn't match. */
  abstract verify(
    request: IncomingWebhookRequest,
    keys: readonly Uint8Array[],
    context: SchemeContext,
  ): SchemeVerification | Promise<SchemeVerification>;

  /** The id to deduplicate by, when `verify()` gave none (e.g. the payload's `id`). */
  idFromPayload?(payload: unknown, request: IncomingWebhookRequest): string | undefined;

  /** The HMAC key of a configured secret. Default: its UTF-8 bytes. */
  key(secret: string): Uint8Array {
    return utf8(secret);
  }

  /** Throw a verification failure with `reason` (only logs and events see it). */
  protected fail(reason: VerificationFailureReason, detail?: string): never {
    throw new WebhookVerificationError(reason, detail);
  }

  /**
   * Constant-time equality of two signatures (strings compare as UTF-8). Different lengths
   * are unequal, after a comparison of the same cost, so timing doesn't reveal a prefix.
   */
  static matches(a: string | Uint8Array, b: string | Uint8Array): boolean {
    const x = typeof a === 'string' ? utf8(a) : a;
    const y = typeof b === 'string' ? utf8(b) : b;

    if (x.byteLength !== y.byteLength) {
      timingSafeEqual(x, x);

      return false;
    }

    return timingSafeEqual(x, y);
  }

  /** HMAC over the parts, for subclasses. */
  static hmac(
    algorithm: 'sha256' | 'sha1' | 'sha512',
    key: Uint8Array,
    ...parts: readonly (Uint8Array | string)[]
  ): Uint8Array {
    return hmac(algorithm, key, ...parts);
  }

  /** Check a signed timestamp (epoch seconds) is within the replay window of now. */
  protected checkTimestamp(seconds: number, context: SchemeContext): Date {
    if (!Number.isSafeInteger(seconds))
      this.fail('invalid-header', 'the timestamp is not an integer');

    const ms = seconds * 1000;

    if (Math.abs(context.now - ms) > context.tolerance)
      this.fail(
        'timestamp-out-of-tolerance',
        `signed ${Math.round((context.now - ms) / 1000)}s from now, tolerance ${context.tolerance / 1000}s`,
      );

    return new Date(ms);
  }
}
