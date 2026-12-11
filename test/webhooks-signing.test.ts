import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import {
  GithubWebhookScheme,
  StandardWebhookScheme,
  StripeWebhookScheme,
  WebhookSignatureScheme,
  WebhookVerificationError,
  generateSecret,
  secretKey,
  signStandard,
  type IncomingWebhookRequest,
  type SchemeContext,
} from 'bunavel/webhooks';
import { signWebhook } from 'bunavel/webhooks/testing';

/*
 * Known-answer vectors published with the Standard Webhooks reference libraries
 * (libraries/javascript/src/webhook.test.ts), and GitHub's documented example.
 */
const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
const MSG_ID = 'msg_p5jXN8AQM9LWM0D4loKWxJek';
const PAYLOAD = '{"test": 2432232314}';
const SIGNED_AT = 1614265330;
const enc = new TextEncoder();

const ctx = (now = Date.now(), tolerance = 5 * 60_000, header?: string): SchemeContext => ({
  now,
  tolerance,
  header,
});

function standardRequest(
  body: string | Uint8Array,
  headers: Record<string, string>,
): IncomingWebhookRequest {
  return {
    headers: new Headers(headers),
    body: typeof body === 'string' ? enc.encode(body) : body,
  };
}

/** Headers of PAYLOAD signed now by an independent node:crypto implementation. */
function referenceHeaders(timestamp = Math.floor(Date.now() / 1000), body: string = PAYLOAD) {
  const key = Buffer.from(SECRET.slice('whsec_'.length), 'base64');
  const sig = createHmac('sha256', key).update(`${MSG_ID}.${timestamp}.${body}`).digest('base64');

  return {
    'webhook-id': MSG_ID,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': `v1,${sig}`,
  };
}

describe('Standard Webhooks signing', () => {
  const scheme = new StandardWebhookScheme();
  const keys = [secretKey(SECRET)];

  test('signs the published known-answer vector', () => {
    expect(signStandard(keys, MSG_ID, SIGNED_AT, PAYLOAD)).toBe(
      'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
    );
  });

  test('signs a binary (non-UTF-8) payload byte for byte, as the published vector', () => {
    const binary = Uint8Array.from({ length: 256 }, (_, i) => i);

    expect(signStandard(keys, MSG_ID, SIGNED_AT, binary)).toBe(
      'v1,sEcZ042G8Crqgxbybb3y0eDxQR3TcfYsk11I1XULhSI=',
    );
  });

  test('the whsec_ prefix is optional and surrounding whitespace ignored', () => {
    expect(secretKey(SECRET.slice(6))).toEqual(secretKey(SECRET));
    expect(secretKey(`  ${SECRET}\n`)).toEqual(secretKey(SECRET));
    expect(() => secretKey('whsec_')).toThrow();
    expect(() => secretKey('not base64!')).toThrow();
  });

  test('several keys give space-separated signatures (a rotation overlap)', () => {
    const other = secretKey(generateSecret());
    const header = signStandard([keys[0]!, other], MSG_ID, SIGNED_AT, PAYLOAD);

    expect(header.split(' ')).toHaveLength(2);
    expect(header.split(' ')[0]).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });

  test('verifies a valid signature and returns id and timestamp', () => {
    const headers = referenceHeaders();
    const out = scheme.verify(standardRequest(PAYLOAD, headers), keys, ctx());

    expect(out.id).toBe(MSG_ID);
    expect(out.timestamp?.getTime()).toBe(Number(headers['webhook-timestamp']) * 1000);
  });

  const reason = (fn: () => unknown): string | undefined => {
    try {
      fn();
    } catch (error) {
      if (error instanceof WebhookVerificationError) return error.reason;

      throw error;
    }

    return undefined;
  };

  test('missing headers, a bad timestamp and an id with "." are refused', () => {
    for (const drop of ['webhook-id', 'webhook-timestamp', 'webhook-signature']) {
      const headers: Record<string, string> = referenceHeaders();

      delete headers[drop];
      expect(reason(() => scheme.verify(standardRequest(PAYLOAD, headers), keys, ctx()))).toBe(
        'missing-header',
      );
    }

    expect(
      reason(() =>
        scheme.verify(
          standardRequest(PAYLOAD, { ...referenceHeaders(), 'webhook-timestamp': 'hello' }),
          keys,
          ctx(),
        ),
      ),
    ).toBe('invalid-header');
    expect(
      reason(() =>
        scheme.verify(
          standardRequest(PAYLOAD, { ...referenceHeaders(), 'webhook-id': 'a.b' }),
          keys,
          ctx(),
        ),
      ),
    ).toBe('invalid-header');
  });

  test('invalid, partial, empty and unknown-version signatures fail', () => {
    const good = referenceHeaders();

    for (const sig of [
      'v1,dawfeoifkpqwoekfpqoekf',
      good['webhook-signature'].slice(0, -4),
      'v1,',
      `v2,${good['webhook-signature'].slice(3)}`,
    ])
      expect(
        reason(() =>
          scheme.verify(
            standardRequest(PAYLOAD, { ...good, 'webhook-signature': sig }),
            keys,
            ctx(),
          ),
        ),
      ).toBe('invalid-signature');
  });

  test('a list with one valid signature passes; malformed entries are skipped', () => {
    const good = referenceHeaders();
    const sig = [
      'v1,Ceo5qEr07ixe2NLpvHk3FH9bwy/WavXrAFQ/9tdO6mc=',
      'v2,Ceo5qEr07ixe2NLpvHk3FH9bwy/WavXrAFQ/9tdO6mc=',
      'v1,not-base64!',
      'garbage',
      good['webhook-signature'],
    ].join(' ');

    expect(
      scheme.verify(standardRequest(PAYLOAD, { ...good, 'webhook-signature': sig }), keys, ctx())
        .id,
    ).toBe(MSG_ID);
  });

  test('a tampered body fails', () => {
    expect(
      reason(() =>
        scheme.verify(standardRequest('{"test": 2432232315}', referenceHeaders()), keys, ctx()),
      ),
    ).toBe('invalid-signature');
  });

  test('timestamps older or newer than the tolerance fail', () => {
    const now = Date.now();
    const old = Math.floor(now / 1000) - 5 * 60 - 1;
    const future = Math.floor(now / 1000) + 5 * 60 + 1;

    for (const ts of [old, future])
      expect(
        reason(() => scheme.verify(standardRequest(PAYLOAD, referenceHeaders(ts)), keys, ctx(now))),
      ).toBe('timestamp-out-of-tolerance');
  });

  test('any one of several receiver secrets matching passes', () => {
    const rotated = [secretKey(generateSecret()), keys[0]!];

    expect(scheme.verify(standardRequest(PAYLOAD, referenceHeaders()), rotated, ctx()).id).toBe(
      MSG_ID,
    );
  });

  test('signWebhook() output verifies', () => {
    const { headers, body } = signWebhook({
      scheme: 'standard',
      secret: SECRET,
      payload: { a: 1 },
      id: 'msg_1',
    });

    expect(scheme.verify(standardRequest(body, headers), keys, ctx()).id).toBe('msg_1');
  });
});

describe('Stripe-style signing', () => {
  const secret = 'whsec_test_stripe_secret';
  const scheme = new StripeWebhookScheme();
  const keys = [scheme.key(secret)];
  const body = '{"id":"evt_1","object":"event"}';

  /** An independent reference: Stripe signs "t.body" with HMAC-SHA256, hex, keyed by the secret string. */
  const reference = (t: number, payload = body) =>
    `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`;

  test('verifies the reference signature; the id comes from the payload', () => {
    const t = Math.floor(Date.now() / 1000);
    const req = standardRequest(body, { 'stripe-signature': reference(t) });
    const out = scheme.verify(req, keys, ctx());

    expect(out.timestamp?.getTime()).toBe(t * 1000);
    expect(scheme.idFromPayload(JSON.parse(body))).toBe('evt_1');
  });

  test('signWebhook() matches the reference byte for byte', () => {
    const at = new Date(1_700_000_000_000);
    const signed = signWebhook({ scheme: 'stripe', secret, payload: body, timestamp: at });

    expect(signed.headers['stripe-signature']).toBe(reference(1_700_000_000));
  });

  test('several v1 entries: one matching passes; a custom header name works', () => {
    const t = Math.floor(Date.now() / 1000);
    const value = `t=${t},v1=${'0'.repeat(64)},${reference(t).split(',')[1]}`;

    expect(() =>
      scheme.verify(
        standardRequest(body, { 'x-carrier-sig': value }),
        keys,
        ctx(Date.now(), 300_000, 'x-carrier-sig'),
      ),
    ).not.toThrow();
  });

  test('tampered, expired and malformed headers fail with their reason', () => {
    const t = Math.floor(Date.now() / 1000);

    const check = (headers: Record<string, string>, payload = body) => {
      try {
        scheme.verify(standardRequest(payload, headers), keys, ctx());
      } catch (e) {
        return (e as WebhookVerificationError).reason;
      }
    };

    expect(check({ 'stripe-signature': reference(t) }, `${body} `)).toBe('invalid-signature');
    expect(check({ 'stripe-signature': reference(t - 301) })).toBe('timestamp-out-of-tolerance');
    expect(check({ 'stripe-signature': `v1=${'a'.repeat(64)}` })).toBe('invalid-header');
    expect(check({ 'stripe-signature': `t=${t}` })).toBe('invalid-header');
    expect(check({})).toBe('missing-header');
  });
});

describe('GitHub signing', () => {
  const scheme = new GithubWebhookScheme();

  test("verifies GitHub's documented example", () => {
    // docs.github.com, "Validating webhook deliveries": secret, payload and expected signature.
    const keys = [scheme.key("It's a Secret to Everybody")];
    const req = standardRequest('Hello, World!', {
      'x-hub-signature-256':
        'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
      'x-github-delivery': '72d3162e-cc78-11e3-81ab-4c9367dc0958',
    });

    expect(scheme.verify(req, keys, ctx())).toEqual({});
    expect(scheme.idFromPayload(null, req)).toBe('72d3162e-cc78-11e3-81ab-4c9367dc0958');
  });

  test('a wrong signature, a wrong prefix and no header fail', () => {
    const keys = [scheme.key('s')];
    const reasons = (<Array<Record<string, string>>>[
      { 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` },
      { 'x-hub-signature-256': `sha1=${'0'.repeat(40)}` },
      {},
    ]).map((h) => {
      try {
        scheme.verify(standardRequest('{}', h), keys, ctx());
      } catch (e) {
        return (e as WebhookVerificationError).reason;
      }
    });

    expect(reasons).toEqual(['invalid-signature', 'invalid-header', 'missing-header']);
  });

  test('signWebhook() output verifies', () => {
    const signed = signWebhook({ scheme: 'github', secret: 's', payload: { zen: 'ok' }, id: 'd1' });

    expect(() =>
      scheme.verify(standardRequest(signed.body, signed.headers), [scheme.key('s')], ctx()),
    ).not.toThrow();
  });
});

describe('custom schemes', () => {
  class AcmeScheme extends WebhookSignatureScheme {
    verify({ headers, body }: IncomingWebhookRequest, keys: readonly Uint8Array[]) {
      const sent = headers.get('x-acme') ?? this.fail('missing-header');
      const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

      if (
        !keys.some((k) =>
          WebhookSignatureScheme.matches(sent, hex(WebhookSignatureScheme.hmac('sha512', k, body))),
        )
      )
        this.fail('invalid-signature');

      return { id: headers.get('x-acme-id') ?? undefined };
    }
  }

  test('a subclass verifies with the helpers', () => {
    const scheme = new AcmeScheme();
    const key = scheme.key('k');
    const sig = createHmac('sha512', 'k').update('{}').digest('hex');

    expect(
      scheme.verify(standardRequest('{}', { 'x-acme': sig, 'x-acme-id': 'a1' }), [key]).id,
    ).toBe('a1');
    expect(() =>
      scheme.verify(standardRequest('{}', { 'x-acme': sig.replace(/^./, 'f') }), [key]),
    ).toThrow(WebhookVerificationError);
  });

  test('matches() is constant-time equality, false on different lengths', () => {
    expect(WebhookSignatureScheme.matches('abc', 'abc')).toBe(true);
    expect(WebhookSignatureScheme.matches('abc', 'abd')).toBe(false);
    expect(WebhookSignatureScheme.matches('abc', 'abcd')).toBe(false);
    expect(WebhookSignatureScheme.matches(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(
      true,
    );
  });
});
