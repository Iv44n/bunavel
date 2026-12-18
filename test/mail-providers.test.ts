import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  MailBatchError,
  MailSendError,
  MailTransportError,
  MailValidationError,
  Mailer,
  parseRetryAfter,
  postmark,
  resend,
  template,
  testTransport,
  type MailMessage,
  type MailTransport,
} from 'bunavel/mail';
import { Welcome } from './fixtures/mail/welcome';
import { serveLocal } from './fixtures/listen';

/** A fake provider API: records requests, answers from a script (default: the `ok` reply). */
function fakeApi(ok: (req: Recorded) => Response) {
  const requests: Recorded[] = [];
  const script: Array<(req: Recorded) => Response | Promise<Response>> = [];
  const server = serveLocal({
    async fetch(req) {
      const rec: Recorded = {
        method: req.method,
        path: new URL(req.url).pathname,
        headers: Object.fromEntries(req.headers),
        body: await req.json().catch(() => undefined),
        at: Date.now(),
      };

      requests.push(rec);

      return (script.shift() ?? ok)(rec);
    },
  });

  return {
    url: server.url.origin,
    requests,
    /** Answer the next requests with these, in order. */
    reply(...responses: Array<Response | ((req: Recorded) => Response | Promise<Response>)>) {
      // clone() is typed as undici's Response here; it is Bun's at run time.
      for (const r of responses)
        script.push(typeof r === 'function' ? r : () => r.clone() as unknown as Response);
    },
    reset() {
      requests.length = 0;
      script.length = 0;
    },
    stop: () => server.stop(true),
  };
}

interface Recorded {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  at: number;
}

const resendApi = fakeApi((req) =>
  Array.isArray(req.body)
    ? Response.json({ data: req.body.map((_, i) => ({ id: `re_b${i}` })) })
    : Response.json({ id: 're_123' }),
);
const postmarkApi = fakeApi((req) =>
  Array.isArray(req.body)
    ? Response.json(
        req.body.map((_, i) => ({
          ErrorCode: 0,
          Message: 'OK',
          MessageID: `pm-b${i}`,
          To: 'x',
          SubmittedAt: '2026-12-05T00:00:00Z',
        })),
      )
    : Response.json({
        To: 'ada@example.com',
        SubmittedAt: '2026-12-05T00:00:00Z',
        MessageID: 'pm-123',
        ErrorCode: 0,
        Message: 'OK',
      }),
);

afterAll(() => {
  resendApi.stop();
  postmarkApi.stop();
});
beforeEach(() => {
  resendApi.reset();
  postmarkApi.reset();
});

const FROM = 'Acme <hello@acme.dev>';
const fast = { retries: 2, minDelay: 1, maxDelay: 5 };
const re = (extra: Partial<Parameters<typeof resend>[0]> = {}) =>
  resend({ apiKey: 're_test', baseUrl: resendApi.url, ...extra });
const pm = (extra: Partial<Parameters<typeof postmark>[0]> = {}) =>
  postmark({ serverToken: 'pm-token', baseUrl: postmarkApi.url, ...extra });

const full: MailMessage = {
  from: '"Acme, Inc." <hello@acme.dev>',
  to: ['Ada Lovelace <ada@example.com>', 'grace@example.com'],
  cc: 'cc@example.com',
  bcc: ['bcc@example.com'],
  replyTo: 'support@acme.dev',
  subject: 'Your invoice',
  html: '<p>Hi</p>',
  text: 'Hi',
  attachments: [
    { filename: 'invoice.txt', content: 'total: 1', contentType: 'text/plain' },
    {
      filename: 'logo.png',
      content: new Uint8Array([137, 80]),
      contentType: 'image/png',
      contentId: 'logo',
    },
  ],
  headers: { 'List-Unsubscribe': '<https://acme.dev/u>' },
  tags: { category: 'invoice' },
};

test('a baseUrl with trailing slashes still posts to the provider path', async () => {
  await new Mailer({ from: FROM, transport: re({ baseUrl: `${resendApi.url}///` }) }).send({
    to: 'a@x.dev',
    subject: 's',
    text: 't',
  });
  await new Mailer({ from: FROM, transport: pm({ baseUrl: `${postmarkApi.url}/` }) }).send({
    to: 'a@x.dev',
    subject: 's',
    text: 't',
  });

  expect(resendApi.requests.map((r) => r.path)).toEqual(['/emails']);
  expect(postmarkApi.requests.map((r) => r.path)).toEqual(['/email']);
});

describe('resend()', () => {
  test('maps every field to POST /emails, with auth, user agent and idempotency key', async () => {
    const m = new Mailer({ from: FROM, transport: re() });
    const result = await m.send(
      { ...full, provider: { resend: { scheduled_at: 'in 1 min' } } },
      { idempotencyKey: 'order-42' },
    );

    expect(result).toMatchObject({ id: 're_123', transport: 'resend', attempts: 1 });
    const [req] = resendApi.requests;

    expect(req!.method).toBe('POST');
    expect(req!.path).toBe('/emails');
    expect(req!.headers.authorization).toBe('Bearer re_test');
    expect(req!.headers['content-type']).toBe('application/json');
    expect(req!.headers['user-agent']).toStartWith('bunavel-mail/');
    expect(req!.headers['idempotency-key']).toBe('order-42');
    expect(req!.body).toEqual({
      from: '"Acme, Inc." <hello@acme.dev>',
      to: ['Ada Lovelace <ada@example.com>', 'grace@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      reply_to: ['support@acme.dev'],
      subject: 'Your invoice',
      html: '<p>Hi</p>',
      text: 'Hi',
      headers: { 'List-Unsubscribe': '<https://acme.dev/u>' },
      attachments: [
        { filename: 'invoice.txt', content: btoa('total: 1'), content_type: 'text/plain' },
        { filename: 'logo.png', content: 'iVA=', content_type: 'image/png', content_id: 'logo' },
      ],
      tags: [{ name: 'category', value: 'invoice' }],
      scheduled_at: 'in 1 min',
    });
  });

  test('a React template is sent as rendered html and text', async () => {
    const m = new Mailer({ from: FROM, transport: re() });

    await m.send({
      to: 'ada@example.com',
      subject: 'Hi',
      react: template(Welcome, { name: 'Ada', url: 'https://x.dev' }),
    });
    const body = resendApi.requests[0]!.body as { html: string; text: string };

    expect(body.html).toContain('Welcome, <!-- -->Ada');
    expect(body.text).toContain('WELCOME, ADA!');
  });

  test('error body maps to status, code and provider message; 4xx is not retried', async () => {
    resendApi.reply(
      Response.json(
        { statusCode: 422, name: 'invalid_parameter', message: 'Invalid `to` field.' },
        { status: 422 },
      ),
    );
    const m = new Mailer({ from: FROM, transport: re(), retries: fast });
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error).toBeInstanceOf(MailSendError);
    expect(error).toMatchObject({
      transport: 'resend',
      status: 422,
      code: 'invalid_parameter',
      providerMessage: 'Invalid `to` field.',
      delivery: 'not_sent',
      permanent: true,
    });
    expect(error.message).toBe(
      'Mail not sent: resend: HTTP 422 invalid_parameter: Invalid `to` field.',
    );
    expect(resendApi.requests).toHaveLength(1);
  });

  test('429 is retried after Retry-After, with the same idempotency key', async () => {
    resendApi.reply(
      Response.json(
        { statusCode: 429, name: 'rate_limit_exceeded', message: 'Too many requests' },
        { status: 429, headers: { 'retry-after': '0.2' } },
      ),
    );
    const m = new Mailer({ from: FROM, transport: re(), retries: fast });
    const result = await m.send({ to: 'a@x.dev', subject: 's', text: 't' });

    expect(result.attempts).toBe(2);
    const [first, second] = resendApi.requests;

    expect(second!.at - first!.at).toBeGreaterThanOrEqual(190);
    expect(second!.headers['idempotency-key']).toBe(first!.headers['idempotency-key']!);
  });

  test('quota 429s and a Retry-After over maxRetryAfter are not retried', async () => {
    const m = new Mailer({
      from: FROM,
      transport: re(),
      retries: { ...fast, maxRetryAfter: 1000 },
    });

    resendApi.reply(
      Response.json(
        { statusCode: 429, name: 'daily_quota_exceeded', message: 'quota' },
        { status: 429 },
      ),
    );
    await expect(m.send({ to: 'a@x.dev', subject: 's', text: 't' })).rejects.toThrow(
      /daily_quota_exceeded/,
    );
    resendApi.reply(
      Response.json(
        { name: 'rate_limit_exceeded' },
        { status: 429, headers: { 'retry-after': '60' } },
      ),
    );
    await expect(m.send({ to: 'a@x.dev', subject: 's', text: 't' })).rejects.toThrow(/429/);
    expect(resendApi.requests).toHaveLength(2);
  });

  test('5xx is retried with backoff until retries run out', async () => {
    const boom = Response.json(
      { statusCode: 500, name: 'application_error', message: 'oops' },
      { status: 500 },
    );

    resendApi.reply(boom, boom, boom);
    const m = new Mailer({ from: FROM, transport: re(), retries: fast });
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error.failures).toHaveLength(3);
    expect(error).toMatchObject({
      status: 500,
      code: 'application_error',
      delivery: 'unknown',
      permanent: false,
    });
    expect(resendApi.requests).toHaveLength(3);
  });

  test('sendBatch uses POST /emails/batch; messages with attachments go one by one', async () => {
    const m = new Mailer({ from: FROM, transport: re() });
    const results = await m.sendBatch([
      { to: 'a@x.dev', subject: 'a', text: 'a' },
      {
        to: 'b@x.dev',
        subject: 'b',
        text: 'b',
        attachments: [{ filename: 'f.txt', content: 'f' }],
      },
      { to: 'c@x.dev', subject: 'c', text: 'c' },
    ]);

    expect(results.map((r) => r.id)).toEqual(['re_b0', 're_123', 're_b1']);
    const batch = resendApi.requests.find((r) => r.path === '/emails/batch')!;

    expect((batch.body as Array<{ to: string[] }>).map((b) => b.to)).toEqual([
      ['a@x.dev'],
      ['c@x.dev'],
    ]);
    expect(batch.headers['idempotency-key']).toMatch(/:0-2$/);
    expect(resendApi.requests.filter((r) => r.path === '/emails')).toHaveLength(1);
  });

  test('validates tags against Resend rules before sending', async () => {
    const m = new Mailer({ from: FROM, transport: re() });
    const error = await m
      .send({ to: 'a@x.dev', subject: 's', text: 't', tags: { 'bad tag': 'x' } })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MailValidationError);
    expect(resendApi.requests).toHaveLength(0);
  });
});

describe('postmark()', () => {
  test('maps every field to POST /email with the server token', async () => {
    const m = new Mailer({ from: FROM, transport: pm({ messageStream: 'outbound' }) });
    const result = await m.send({
      ...full,
      provider: { postmark: { TrackOpens: true, Tag: 'invoice' } },
    });

    expect(result).toMatchObject({ id: 'pm-123', transport: 'postmark' });
    const [req] = postmarkApi.requests;

    expect(req!.path).toBe('/email');
    expect(req!.headers['x-postmark-server-token']).toBe('pm-token');
    expect(req!.headers.accept).toBe('application/json');
    expect(req!.headers['content-type']).toBe('application/json');
    expect(req!.body).toEqual({
      From: '"Acme, Inc." <hello@acme.dev>',
      To: 'Ada Lovelace <ada@example.com>, grace@example.com',
      Cc: 'cc@example.com',
      Bcc: 'bcc@example.com',
      ReplyTo: 'support@acme.dev',
      Subject: 'Your invoice',
      HtmlBody: '<p>Hi</p>',
      TextBody: 'Hi',
      Headers: [{ Name: 'List-Unsubscribe', Value: '<https://acme.dev/u>' }],
      Attachments: [
        { Name: 'invoice.txt', Content: btoa('total: 1'), ContentType: 'text/plain' },
        { Name: 'logo.png', Content: 'iVA=', ContentType: 'image/png', ContentID: 'cid:logo' },
      ],
      Metadata: { category: 'invoice' },
      MessageStream: 'outbound',
      TrackOpens: true,
      Tag: 'invoice',
    });
  });

  test('422 ErrorCode maps to code and provider message, not retried', async () => {
    postmarkApi.reply(
      Response.json(
        { ErrorCode: 406, Message: 'You tried to send to inactive recipient(s).' },
        { status: 422 },
      ),
    );
    const m = new Mailer({ from: FROM, transport: pm(), retries: fast });
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error).toMatchObject({
      transport: 'postmark',
      status: 422,
      code: '406',
      providerMessage: 'You tried to send to inactive recipient(s).',
      permanent: true,
    });
    expect(postmarkApi.requests).toHaveLength(1);
  });

  test('401 bad token, then 503 retried', async () => {
    postmarkApi.reply(
      Response.json({ ErrorCode: 10, Message: 'Bad or missing API token' }, { status: 401 }),
    );
    const m = new Mailer({ from: FROM, transport: pm(), retries: fast });

    await expect(m.send({ to: 'a@x.dev', subject: 's', text: 't' })).rejects.toThrow(
      'postmark: HTTP 401 10: Bad or missing API token',
    );
    postmarkApi.reply(Response.json({ ErrorCode: 100, Message: 'Maintenance' }, { status: 503 }));
    expect((await m.send({ to: 'a@x.dev', subject: 's', text: 't' })).attempts).toBe(2);
  });

  test('batch: per-message refusals inside a 200 are reported per message', async () => {
    postmarkApi.reply(
      Response.json([
        { ErrorCode: 0, Message: 'OK', MessageID: 'pm-1' },
        { ErrorCode: 300, Message: 'Invalid email request' },
      ]),
    );
    const m = new Mailer({ from: FROM, transport: pm() });
    const error = (await m
      .sendBatch([
        { to: 'a@x.dev', subject: 'a', text: 'a' },
        { to: 'b@x.dev', subject: 'b', text: 'b' },
      ])
      .catch((e: unknown) => e)) as MailBatchError;

    expect(error).toBeInstanceOf(MailBatchError);
    expect(error.results[0]).toMatchObject({ id: 'pm-1', transport: 'postmark' });
    expect(error.failed[0]!.index).toBe(1);
    expect(error.failed[0]!.error).toMatchObject({
      code: '300',
      providerMessage: 'Invalid email request',
    });
    expect(postmarkApi.requests[0]!.path).toBe('/email/batch');
  });

  test('more than 50 recipients is refused before sending', async () => {
    const m = new Mailer({ from: FROM, transport: pm() });
    const to = Array.from({ length: 51 }, (_, i) => `u${i}@x.dev`);

    await expect(m.send({ to, subject: 's', text: 't' })).rejects.toBeInstanceOf(
      MailValidationError,
    );
  });
});

describe('fallback', () => {
  test('a definite failure falls back to the next transport', async () => {
    resendApi.reply(
      Response.json({ name: 'restricted_api_key', message: 'nope' }, { status: 401 }),
    );
    const m = new Mailer({ from: FROM, transports: [re(), pm()], retries: fast });
    const result = await m.send({ to: 'a@x.dev', subject: 's', text: 't' });

    expect(result).toMatchObject({ transport: 'postmark', id: 'pm-123', attempts: 2 });
  });

  test('retries exhaust on 429 then fall back', async () => {
    const limited = Response.json(
      { name: 'rate_limit_exceeded' },
      { status: 429, headers: { 'retry-after': '0' } },
    );

    resendApi.reply(limited, limited, limited);
    const m = new Mailer({ from: FROM, transports: [re(), pm()], retries: fast });
    const result = await m.send({ to: 'a@x.dev', subject: 's', text: 't' });

    expect(result).toMatchObject({ transport: 'postmark', attempts: 4 });
  });

  test('connection refused falls back (nothing was sent)', async () => {
    const dead = resend({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1' });
    const m = new Mailer({ from: FROM, transports: [dead, pm()], retries: 0 });
    const result = await m.send({ to: 'a@x.dev', subject: 's', text: 't' });

    expect(result.transport).toBe('postmark');
  });

  test('an unknown outcome (500) stops, unless fallbackOnUnknown', async () => {
    const boom = Response.json({ name: 'application_error' }, { status: 500 });

    resendApi.reply(boom);
    const m = new Mailer({ from: FROM, transports: [re(), pm()], retries: 0 });
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error).toMatchObject({ transport: 'resend', status: 500, delivery: 'unknown' });
    expect(postmarkApi.requests).toHaveLength(0);

    resendApi.reply(boom);
    const m2 = new Mailer({
      from: FROM,
      transports: [re(), pm()],
      retries: 0,
      fallbackOnUnknown: true,
    });

    expect((await m2.send({ to: 'a@x.dev', subject: 's', text: 't' })).transport).toBe('postmark');
  });

  test('every transport failing reports each failure', async () => {
    const a = testTransport({ name: 'a' }).failNext(
      new MailTransportError('a', 'down', { status: 403 }),
    );
    const b = testTransport({ name: 'b' }).failNext(
      new MailTransportError('b', 'also down', { status: 401 }),
    );
    const m = new Mailer({ from: FROM, transports: [a, b] });
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error.failures.map((f) => f.transport)).toEqual(['a', 'b']);
    expect(error.transport).toBe('b');
  });

  test('a batch that fails on one transport falls back as a batch', async () => {
    resendApi.reply(Response.json({ name: 'service_unavailable' }, { status: 503 }));
    const m = new Mailer({ from: FROM, transports: [re(), pm()], retries: 0 });
    const results = await m.sendBatch([
      { to: 'a@x.dev', subject: 'a', text: 'a' },
      { to: 'b@x.dev', subject: 'b', text: 'b' },
    ]);

    expect(results.map((r) => r.transport)).toEqual(['postmark', 'postmark']);
    expect(postmarkApi.requests[0]!.path).toBe('/email/batch');
  });
});

describe('timeouts and cancellation', () => {
  const hanging = (): MailTransport => ({
    name: 'slow',
    idempotent: true,
    // Ignores the signal on purpose: the Mailer must still time it out.
    send: () => new Promise(() => {}),
  });

  test('a per-attempt timeout is retryable on an idempotent transport, then reported with delivery unknown', async () => {
    const m = new Mailer({
      from: FROM,
      transport: hanging(),
      timeout: 30,
      retries: { retries: 1, minDelay: 1 },
    });
    const started = Date.now();
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error).toBeInstanceOf(MailSendError);
    expect(error.failures).toHaveLength(2);
    expect(error).toMatchObject({ code: 'timeout', delivery: 'unknown', transport: 'slow' });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test('fetch is aborted on timeout (per-send override)', async () => {
    resendApi.reply(async () => {
      await Bun.sleep(500);

      return Response.json({ id: 'late' });
    });
    const m = new Mailer({ from: FROM, transport: re(), retries: 0 });

    await expect(
      m.send({ to: 'a@x.dev', subject: 's', text: 't' }, { timeout: 50 }),
    ).rejects.toThrow('resend: timed out after 50 ms');
  });

  test("the caller's signal cancels retries and rejects with its reason", async () => {
    const boom = Response.json({ name: 'application_error' }, { status: 500 });

    resendApi.reply(boom, boom, boom);
    const m = new Mailer({ from: FROM, transport: re(), retries: { retries: 5, minDelay: 200 } });
    const controller = new AbortController();

    setTimeout(() => controller.abort(new Error('user cancelled')), 50);
    await expect(
      m.send({ to: 'a@x.dev', subject: 's', text: 't' }, { signal: controller.signal }),
    ).rejects.toThrow('user cancelled');
    expect(resendApi.requests).toHaveLength(1);
  });
});

test('parseRetryAfter: seconds and HTTP dates', () => {
  expect(parseRetryAfter('3')).toBe(3000);
  expect(parseRetryAfter(null)).toBeUndefined();
  expect(parseRetryAfter('soon')).toBeUndefined();
  const now = Date.parse('2026-12-05T00:00:00Z');

  expect(parseRetryAfter('Sat, 05 Dec 2026 00:00:10 GMT', now)).toBe(10_000);
});

test('transport factories require credentials', () => {
  expect(() => resend({ apiKey: '' })).toThrow(/apiKey is required/);
  expect(() => postmark({} as never)).toThrow(/serverToken is required/);
});

describe('unknown outcomes on a transport without idempotency keys', () => {
  // Accepts every request (it is "delivered") but answers after the Mailer's timeout.
  const slowAccept = () =>
    postmarkApi.reply(
      ...Array.from({ length: 5 }, () => async (req: Recorded) => {
        await Bun.sleep(150);

        return Array.isArray(req.body)
          ? Response.json(req.body.map((_, i) => ({ ErrorCode: 0, MessageID: `pm-${i}` })))
          : Response.json({ ErrorCode: 0, MessageID: 'pm-late' });
      }),
    );

  test('Postmark: a timeout is not retried, and the error says a retry is unsafe', async () => {
    slowAccept();
    const m = new Mailer({ from: FROM, transport: pm(), timeout: 50, retries: fast });
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error).toMatchObject({ code: 'timeout', delivery: 'unknown', retrySafe: false });
    expect(error.failures).toHaveLength(1);
    await Bun.sleep(200);
    expect(postmarkApi.requests).toHaveLength(1); // one copy, not three
  });

  test('Postmark batch: one request, not one per retry', async () => {
    slowAccept();
    const m = new Mailer({ from: FROM, transport: pm(), timeout: 50, retries: fast });
    const error = (await m
      .sendBatch(['a', 'b', 'c'].map((n) => ({ to: `${n}@x.dev`, subject: 's', text: 't' })))
      .catch((e: unknown) => e)) as MailBatchError;

    expect(error).toBeInstanceOf(MailBatchError);
    expect(error.failed).toHaveLength(3);
    await Bun.sleep(200);
    expect(postmarkApi.requests).toHaveLength(1);
  });

  test('retryUnknown: true retries anyway (duplicates accepted)', async () => {
    slowAccept();
    const m = new Mailer({
      from: FROM,
      transport: pm(),
      timeout: 50,
      retries: fast,
      retryUnknown: true,
    });
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error.failures).toHaveLength(3);
    expect(error.retrySafe).toBe(true);
  });

  test('Resend (idempotent) still retries a 500, and the error is retry-safe', async () => {
    const boom = Response.json({ name: 'application_error' }, { status: 500 });

    resendApi.reply(boom);
    const m = new Mailer({ from: FROM, transport: re(), retries: fast });

    expect((await m.send({ to: 'a@x.dev', subject: 's', text: 't' })).attempts).toBe(2);
    resendApi.reply(boom, boom, boom);
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error).toMatchObject({ delivery: 'unknown', retrySafe: true });
  });
});

describe('Resend idempotency conflicts', () => {
  test('409 concurrent_idempotent_requests: retried on Resend, never sent elsewhere', async () => {
    const busy = Response.json(
      { name: 'concurrent_idempotent_requests', message: 'in progress' },
      { status: 409 },
    );

    resendApi.reply(busy, busy, busy);
    const m = new Mailer({ from: FROM, transports: [re(), pm()], retries: fast });
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error).toMatchObject({ code: 'concurrent_idempotent_requests', delivery: 'unknown' });
    expect(resendApi.requests).toHaveLength(3);
    expect(postmarkApi.requests).toHaveLength(0);
  });

  test('409 invalid_idempotent_request: not retried, not sent elsewhere', async () => {
    resendApi.reply(
      Response.json(
        { name: 'invalid_idempotent_request', message: 'body changed' },
        { status: 409 },
      ),
    );
    const m = new Mailer({ from: FROM, transports: [re(), pm()], retries: fast });
    const error = (await m
      .send({ to: 'a@x.dev', subject: 's', text: 't' })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error).toMatchObject({ code: 'invalid_idempotent_request', delivery: 'unknown' });
    expect(resendApi.requests).toHaveLength(1);
    expect(postmarkApi.requests).toHaveLength(0);
  });
});

test('a message refused inside a Postmark batch falls back alone to the next transport', async () => {
  postmarkApi.reply(
    Response.json([
      { ErrorCode: 0, Message: 'OK', MessageID: 'pm-1' },
      { ErrorCode: 406, Message: 'You tried to send to inactive recipient(s).' },
    ]),
  );
  const backup = testTransport({ name: 'backup' });
  const m = new Mailer({ from: FROM, transports: [pm(), backup] });
  const results = await m.sendBatch([
    { to: 'a@x.dev', subject: 'a', text: 'a' },
    { to: 'b@x.dev', subject: 'b', text: 'b' },
  ]);

  expect(results.map((r) => r.transport)).toEqual(['postmark', 'backup']);
  expect(results[1]!.attempts).toBe(2);
  expect(backup.sent.map((s) => s.to[0]!.address)).toEqual(['b@x.dev']);
  expect(backup.last!.batch).toBe(false);
});

test('resend attachment fields follow the API reference (content_type, content_id)', async () => {
  // https://github.com/resend/resend-openapi (Attachment: content, filename, path, content_type, content_id)
  const m = new Mailer({ from: FROM, transport: re() });

  await m.send({
    to: 'a@x.dev',
    subject: 's',
    html: '<img src="cid:logo">',
    attachments: [
      {
        filename: 'l.png',
        content: new Uint8Array([1]),
        contentType: 'image/png',
        contentId: 'logo',
      },
    ],
  });
  const att = (resendApi.requests[0]!.body as { attachments: Array<Record<string, unknown>> })
    .attachments[0]!;

  expect(Object.keys(att).sort()).toEqual(['content', 'content_id', 'content_type', 'filename']);
});
