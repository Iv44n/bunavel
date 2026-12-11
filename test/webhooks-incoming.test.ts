import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Controller, Post, inject, type Ctx } from 'bunavel';
import { Outbox } from 'bunavel/outbox';
import {
  VerifyWebhook,
  WebhookSignatureScheme,
  WebhookVerifier,
  WebhooksConfigError,
  incomingWebhook,
  type IncomingWebhookRequest,
} from 'bunavel/webhooks';
import { signWebhook } from 'bunavel/webhooks/testing';
import { bootWebhooks, type Booted } from './fixtures/webhooks-app';

const PAYMENTS = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
const CARRIER = 'whsec_carrier_secret';
const GITHUB = 'gh-secret';

class AcmeScheme extends WebhookSignatureScheme {
  verify({ headers, body }: IncomingWebhookRequest, keys: readonly Uint8Array[]) {
    const sent = headers.get('x-acme') ?? this.fail('missing-header');
    const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

    if (
      !keys.some((k) =>
        WebhookSignatureScheme.matches(sent, hex(WebhookSignatureScheme.hmac('sha256', k, body))),
      )
    )
      this.fail('invalid-signature');

    return {};
  }
  override idFromPayload(payload: unknown) {
    return (payload as { ref?: string }).ref;
  }
}

const handled: Array<{ receiver: string; id: string; payload: unknown }> = [];

@Controller('/hooks')
class HooksController {
  private readonly outbox = inject(Outbox);

  @Post('/payments')
  @VerifyWebhook('payments')
  async payments(ctx: Ctx) {
    const webhook = incomingWebhook<{ type: string; data: { amount: number } }>(ctx);
    const result = await this.outbox.transaction((tx) =>
      webhook.processInTransaction(tx, async (t) => {
        await t`insert into payments (id, amount) values (${webhook.id}, ${webhook.payload.data.amount})`;
        handled.push({ receiver: webhook.receiver, id: webhook.id, payload: webhook.payload });

        if (webhook.payload.data.amount < 0) throw new Error('refused');

        return 'ok';
      }),
    );

    return { duplicate: result.duplicate };
  }

  @Post('/carrier')
  @VerifyWebhook('carrier')
  carrier(ctx: Ctx) {
    const w = incomingWebhook(ctx);

    handled.push({ receiver: w.receiver, id: w.id, payload: w.payload });

    return { ok: true };
  }

  @Post('/github')
  @VerifyWebhook('github')
  github(ctx: Ctx) {
    const w = incomingWebhook(ctx);

    handled.push({ receiver: w.receiver, id: w.id, payload: w.payload });

    return null;
  }

  @Post('/acme')
  @VerifyWebhook('acme')
  acme(ctx: Ctx) {
    const w = incomingWebhook(ctx);

    handled.push({ receiver: w.receiver, id: w.id, payload: w.payload });

    return 'ok';
  }

  @Post('/plain')
  plain(ctx: Ctx) {
    return incomingWebhook(ctx).id;
  }
}

const booted: Booted[] = [];

afterEach(async () => {
  handled.length = 0;

  while (booted.length) await booted.pop()!.close();
});

async function boot() {
  const b = await bootWebhooks(
    {
      outgoing: false,
      receivers: {
        payments: { scheme: 'standard', secret: [PAYMENTS] },
        carrier: { scheme: 'stripe', secret: CARRIER, header: 'carrier-signature' },
        github: { scheme: 'github', secret: GITHUB, maxBodySize: 64 },
        acme: { scheme: new AcmeScheme(), secret: 'acme', tolerance: '1m' },
      },
    },
    { controllers: [HooksController] },
  );

  booted.push(b);
  await b.sql`create table payments (id text primary key, amount integer)`;
  const post = (path: string, signed: { headers: Record<string, string>; body: string }) =>
    b.app.handle(path, { method: 'POST', headers: signed.headers, body: signed.body });

  return { ...b, post };
}

const payment = (amount: number) => ({ type: 'payment.succeeded', data: { amount } });

describe('@VerifyWebhook', () => {
  test('a valid webhook reaches the handler with { id, timestamp, payload }', async () => {
    const t = await boot();
    const res = await t.post(
      '/hooks/payments',
      signWebhook({ scheme: 'standard', secret: PAYMENTS, payload: payment(5), id: 'msg_a' }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ duplicate: false });
    expect(handled).toEqual([{ receiver: 'payments', id: 'msg_a', payload: payment(5) }]);
    expect((await t.sql`select * from payments`).length).toBe(1);
  });

  test('tampered, wrongly signed and unsigned requests get a generic 401; the reason is an event', async () => {
    const t = await boot();
    const signed = signWebhook({ scheme: 'standard', secret: PAYMENTS, payload: payment(5) });
    const cases = [
      { ...signed, body: signed.body.replace('5', '6') },
      signWebhook({
        scheme: 'standard',
        secret: 'whsec_dGhpcyBpcyBhIHdyb25nIHNlY3JldCBrZXkhIQ==',
        payload: payment(5),
      }),
      { headers: { 'content-type': 'application/json' }, body: signed.body },
    ];

    for (const c of cases) {
      const res = await t.post('/hooks/payments', c);

      expect(res.status).toBe(401);
      expect(await res.text()).not.toMatch(/invalid-signature|missing-header/);
    }

    expect(handled).toEqual([]);
    expect(t.events.map((e) => e.type === 'verification-failed' && e.reason)).toEqual([
      'invalid-signature',
      'invalid-signature',
      'missing-header',
    ]);
  });

  test('an expired timestamp (outside the 5 minute window) is refused', async () => {
    const t = await boot();
    const res = await t.post(
      '/hooks/payments',
      signWebhook({
        scheme: 'standard',
        secret: PAYMENTS,
        payload: payment(5),
        timestamp: Date.now() - 6 * 60_000,
      }),
    );

    expect(res.status).toBe(401);
    expect(t.events.at(-1)).toMatchObject({ reason: 'timestamp-out-of-tolerance' });
  });

  test('a replayed id is acknowledged with an empty 200 and not processed again', async () => {
    const t = await boot();
    const signed = signWebhook({
      scheme: 'standard',
      secret: PAYMENTS,
      payload: payment(5),
      id: 'msg_r',
    });

    expect((await t.post('/hooks/payments', signed)).status).toBe(200);
    const again = await t.post('/hooks/payments', signed);

    expect(again.status).toBe(200);
    expect(await again.text()).toBe('');
    // Re-signed later with the same id: still a duplicate.
    const resigned = signWebhook({
      scheme: 'standard',
      secret: PAYMENTS,
      payload: payment(5),
      id: 'msg_r',
    });

    expect((await t.post('/hooks/payments', resigned)).status).toBe(200);
    expect(handled).toHaveLength(1);
    expect((await t.sql`select * from payments`).length).toBe(1);
  });

  test('exactly once: concurrent deliveries of one id commit one effect; a failure is retried', async () => {
    const t = await boot();
    const signed = signWebhook({
      scheme: 'standard',
      secret: PAYMENTS,
      payload: payment(7),
      id: 'msg_c',
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => t.post('/hooks/payments', signed)),
    );

    // One runs; the others are answered 200 (already processed) or 409 (still in flight).
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(handled.filter((h) => h.id === 'msg_c')).toHaveLength(1);
    expect((await t.sql`select * from payments`).length).toBe(1);

    // A handler that throws rolls back the inbox record too, so the sender's retry runs it again.
    const failing = signWebhook({
      scheme: 'standard',
      secret: PAYMENTS,
      payload: payment(-1),
      id: 'msg_f',
    });

    expect((await t.post('/hooks/payments', failing)).status).toBe(500);
    expect((await t.post('/hooks/payments', failing)).status).toBe(500);
    expect(handled.filter((h) => h.id === 'msg_f')).toHaveLength(2);
  });

  test('a body that is not JSON is a 400; one over maxBodySize a 413', async () => {
    const t = await boot();
    const notJson = signWebhook({ scheme: 'standard', secret: PAYMENTS, payload: 'not json' });

    expect((await t.post('/hooks/payments', notJson)).status).toBe(400);
    const big = signWebhook({
      scheme: 'github',
      secret: GITHUB,
      payload: { pad: 'x'.repeat(100) },
    });

    expect((await t.post('/hooks/github', big)).status).toBe(413);
    expect(t.events.map((e) => e.type === 'verification-failed' && e.reason)).toEqual([
      'invalid-payload',
      'body-too-large',
    ]);
  });

  test('stripe scheme with a custom header; the id comes from the payload', async () => {
    const t = await boot();
    const signed = signWebhook({
      scheme: 'stripe',
      secret: CARRIER,
      header: 'carrier-signature',
      payload: { id: 'evt_9', status: 'delivered' },
    });

    expect((await t.post('/hooks/carrier', signed)).status).toBe(200);
    expect((await t.post('/hooks/carrier', signed)).status).toBe(200);
    expect(handled).toEqual([
      { receiver: 'carrier', id: 'evt_9', payload: { id: 'evt_9', status: 'delivered' } },
    ]);
    const stale = signWebhook({
      scheme: 'stripe',
      secret: CARRIER,
      header: 'carrier-signature',
      payload: { id: 'evt_1' },
      timestamp: Date.now() - 10 * 60_000,
    });

    expect((await t.post('/hooks/carrier', stale)).status).toBe(401);
  });

  test('github scheme: deduplicated by x-github-delivery', async () => {
    const t = await boot();
    const signed = signWebhook({
      scheme: 'github',
      secret: GITHUB,
      payload: { zen: 'hi' },
      id: 'gh-1',
    });

    expect((await t.post('/hooks/github', signed)).status).toBe(204);
    expect((await t.post('/hooks/github', signed)).status).toBe(200);
    expect(handled.map((h) => h.id)).toEqual(['gh-1']);
  });

  test('a custom scheme class, with its own id and tolerance', async () => {
    const t = await boot();
    const body = JSON.stringify({ ref: 'r-1' });
    const sig = new Bun.CryptoHasher('sha256', 'acme').update(body).digest('hex');
    const res = await t.post('/hooks/acme', { headers: { 'x-acme': sig }, body });

    expect(res.status).toBe(200);
    expect(handled).toEqual([{ receiver: 'acme', id: 'r-1', payload: { ref: 'r-1' } }]);
    expect(
      (await t.post('/hooks/acme', { headers: { 'x-acme': sig.replace(/.$/, '0') }, body })).status,
    ).toBe(401);
  });

  test('incomingWebhook(ctx) on a route without the decorator is a server error', async () => {
    const t = await boot();

    expect((await t.post('/hooks/plain', { headers: {}, body: '{}' })).status).toBe(500);
  });

  test('ids longer than 64 characters are hashed for the inbox', async () => {
    const t = await boot();
    const id = `msg_${'x'.repeat(80)}`;
    const signed = signWebhook({ scheme: 'standard', secret: PAYMENTS, payload: payment(1), id });

    expect((await t.post('/hooks/payments', signed)).status).toBe(200);
    expect(handled[0]!.id).toMatch(/^[0-9a-f]{64}$/);
    expect((await t.post('/hooks/payments', signed)).status).toBe(200);
    expect(handled).toHaveLength(1);
  });

  test('WebhookVerifier works without HTTP, and names unknown receivers', async () => {
    const t = await boot();
    const verifier = t.app.get(WebhookVerifier);
    const s = signWebhook({
      scheme: 'standard',
      secret: PAYMENTS,
      payload: payment(3),
      id: 'msg_v',
    });
    const w = await verifier.verify('payments', {
      headers: new Headers(s.headers),
      body: new TextEncoder().encode(s.body),
    });

    expect(w).toMatchObject({ id: 'msg_v', payload: payment(3) });
    await expect(
      verifier.verify('nope', { headers: new Headers(), body: new Uint8Array() }),
    ).rejects.toBeInstanceOf(WebhooksConfigError);
  });

  test('the replay window is measured against now', async () => {
    const t = await boot();
    const signed = signWebhook({
      scheme: 'standard',
      secret: PAYMENTS,
      payload: payment(2),
      id: 'msg_w',
    });
    const clock = spyOn(Date, 'now').mockImplementation(
      () => Date.prototype.getTime.call(new Date()) + 4 * 60_000,
    );

    try {
      expect((await t.post('/hooks/payments', signed)).status).toBe(200);
    } finally {
      clock.mockRestore();
    }
  });
});
