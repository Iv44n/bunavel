import type {
  IncomingWebhookRequest,
  SchemeContext,
  SchemeVerification,
} from '../interfaces/receiver.interface';
import { concat, hmac, toBase64, utf8 } from '../utils/bytes';
import { WebhookSignatureScheme } from './scheme';
import { secretKey } from './secrets';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/**
 * Standard Webhooks: `webhook-id`, `webhook-timestamp` (seconds) and `webhook-signature`, a
 * space-separated list of `v1,<base64 HMAC-SHA256 of "id.timestamp.body">`. Any listed
 * signature matching any configured secret passes; other versions are ignored.
 */
export class StandardWebhookScheme extends WebhookSignatureScheme {
  override key(secret: string): Uint8Array {
    return secretKey(secret);
  }

  verify(
    { headers, body }: IncomingWebhookRequest,
    keys: readonly Uint8Array[],
    context: SchemeContext,
  ): SchemeVerification {
    const id = headers.get('webhook-id');
    const ts = headers.get('webhook-timestamp');
    const sig = headers.get('webhook-signature');

    if (!id || !ts || !sig)
      this.fail('missing-header', 'a webhook-id, -timestamp or -signature header is missing');

    if (id.includes('.')) this.fail('invalid-header', 'webhook-id contains "."');

    if (!/^\d{1,15}$/.test(ts))
      this.fail('invalid-header', 'webhook-timestamp is not integer seconds');

    const timestamp = this.checkTimestamp(Number(ts), context);
    const content = concat(utf8(`${id}.${ts}.`), body);
    const expected = keys.map((key) => toBase64(hmac('sha256', key, content)));
    let match = false;

    // Every candidate is compared (no early exit), each in constant time.
    for (const entry of sig.split(' ')) {
      const comma = entry.indexOf(',');

      if (comma === -1 || entry.slice(0, comma) !== 'v1') continue;

      const given = entry.slice(comma + 1);

      for (const e of expected) if (WebhookSignatureScheme.matches(given, e)) match = true;
    }

    if (!match) this.fail('invalid-signature', 'no v1 signature matched');

    return { id, timestamp };
  }
}

/**
 * Stripe-style: one header (default `stripe-signature`) of `t=<seconds>,v1=<hex>[,v1=...]`,
 * where v1 is HMAC-SHA256 of `"<t>.<body>"` keyed with the secret's bytes (the whole
 * `whsec_...` string, as Stripe does). The id comes from the payload's `id`.
 */
export class StripeWebhookScheme extends WebhookSignatureScheme {
  verify(
    { headers, body }: IncomingWebhookRequest,
    keys: readonly Uint8Array[],
    context: SchemeContext,
  ): SchemeVerification {
    const name = context.header ?? 'stripe-signature';
    const value = headers.get(name);

    if (!value) this.fail('missing-header', `the ${name} header is missing`);

    let t: string | undefined;
    const sigs: string[] = [];

    for (const part of value.split(',')) {
      const eq = part.indexOf('=');

      if (eq === -1) continue;

      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();

      if (k === 't') t = v;
      else if (k === 'v1') sigs.push(v);
    }

    if (t === undefined || !/^\d{1,15}$/.test(t)) this.fail('invalid-header', `${name} has no t=`);

    if (sigs.length === 0) this.fail('invalid-header', `${name} has no v1=`);

    const timestamp = this.checkTimestamp(Number(t), context);
    const content = concat(utf8(`${t}.`), body);
    const expected = keys.map((key) => hex(hmac('sha256', key, content)));
    let match = false;

    for (const given of sigs)
      for (const e of expected)
        if (WebhookSignatureScheme.matches(given.toLowerCase(), e)) match = true;

    if (!match) this.fail('invalid-signature', `no ${name} v1 signature matched`);

    return { timestamp };
  }

  override idFromPayload(payload: unknown): string | undefined {
    const id = (payload as { id?: unknown } | null)?.id;

    return typeof id === 'string' ? id : undefined;
  }
}

/**
 * GitHub: `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the body>`. GitHub signs no
 * timestamp and no id: there is no replay window, and the id defaults to the unsigned
 * `x-github-delivery` header (set the receiver's `id` to derive it from the signed body).
 */
export class GithubWebhookScheme extends WebhookSignatureScheme {
  verify(
    request: IncomingWebhookRequest,
    keys: readonly Uint8Array[],
    context: SchemeContext,
  ): SchemeVerification {
    const name = context.header ?? 'x-hub-signature-256';
    const value = request.headers.get(name);

    if (!value) this.fail('missing-header', `the ${name} header is missing`);

    if (!value.startsWith('sha256=')) this.fail('invalid-header', `${name} is not sha256=<hex>`);

    const given = value.slice('sha256='.length).toLowerCase();
    let match = false;

    for (const key of keys)
      if (WebhookSignatureScheme.matches(given, hex(hmac('sha256', key, request.body))))
        match = true;

    if (!match) this.fail('invalid-signature', `${name} did not match`);

    return {};
  }

  override idFromPayload(_payload: unknown, request: IncomingWebhookRequest): string | undefined {
    return request.headers.get('x-github-delivery') ?? undefined;
  }
}
