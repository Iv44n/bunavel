import { HttpException } from '@bunavel/http';

/** Why a keyed request was refused. */
export type IdempotencyFailure =
  | 'missing'
  | 'invalid'
  | 'mismatch'
  | 'in-flight'
  | 'unavailable'
  | 'too-large';

const STATUS: Record<IdempotencyFailure, number> = {
  missing: 400,
  invalid: 400,
  mismatch: 422,
  'in-flight': 409,
  unavailable: 409,
  'too-large': 413,
};

const TITLE: Record<IdempotencyFailure, string> = {
  missing: 'Idempotency-Key is missing',
  invalid: 'Idempotency-Key is not valid',
  mismatch: 'Idempotency-Key is already used',
  'in-flight': 'A request is outstanding for this Idempotency-Key',
  unavailable:
    "The original request completed after its response was abandoned; its result isn't available",
  'too-large': 'The request body is too large for an Idempotency-Key',
};

const DETAIL: Record<IdempotencyFailure, string> = {
  missing: 'This operation is idempotent and requires the Idempotency-Key header.',
  invalid: 'The Idempotency-Key header must be a string of 1 to 255 printable ASCII characters.',
  mismatch: 'This Idempotency-Key was used with a different request; use a new key.',
  'in-flight': 'A request with this Idempotency-Key is still being processed; retry later.',
  unavailable:
    'The request with this Idempotency-Key ran to completion after its response was given up on (a timeout or a disconnect), so its result was never recorded. Do not retry it with this key: check its outcome, then use a new key.',
  'too-large':
    'A request with an Idempotency-Key is read in full to fingerprint it, and this body is over the limit.',
};

/**
 * A refused keyed request, answered as `application/problem+json` (RFC 9457), as the
 * Idempotency-Key draft suggests: 400 for a missing or malformed key, 422 for a key reused
 * with another request, 409 while the first request with the key is still running (or when
 * it completed after its response was abandoned, so its result is unknown), 413 for a body
 * too large to fingerprint.
 */
export class IdempotencyException extends HttpException {
  constructor(
    readonly reason: IdempotencyFailure,
    readonly docsUrl?: string,
  ) {
    super(
      STATUS[reason],
      { error: TITLE[reason], message: DETAIL[reason] },
      {
        headers: docsUrl ? { link: `<${docsUrl}>; rel="describedby"` } : undefined,
      },
    );
  }

  private problemType(): string {
    if (this.reason !== 'unavailable') return this.docsUrl ?? 'about:blank';
    return this.docsUrl
      ? `${this.docsUrl}#result-unavailable`
      : 'urn:bunavel:idempotency:result-unavailable';
  }

  override toResponse(): Response {
    const headers = new Headers(this.headers as Bun.HeadersInit | undefined);
    headers.set('content-type', 'application/problem+json');
    const body = {
      type: this.problemType(),
      title: TITLE[this.reason],
      status: this.status,
      detail: DETAIL[this.reason],
      statusCode: this.status,
      message: DETAIL[this.reason],
    };
    return new Response(JSON.stringify(body), { status: this.status, headers });
  }
}
