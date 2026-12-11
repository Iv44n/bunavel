import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, InjectionToken, Module, inject, type Application } from 'bunavel';
import {
  MAIL_OPTIONS,
  MailBatchError,
  MailError,
  MailModule,
  MailSendError,
  MailTransportError,
  MailValidationError,
  Mailer,
  formatAddress,
  logTransport,
  template,
  testTransport,
  type MailMessage,
  type MailTransport,
  type SendResult,
} from 'bunavel/mail';
import { Welcome, welcomeElement } from './fixtures/mail/welcome';

const apps: Application[] = [];

async function start(root: Parameters<typeof Bunavel.create>[0]): Promise<Application> {
  const app = await Bunavel.create(root);

  apps.push(app);
  await app.init();

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

const FROM = 'Acme <hello@acme.dev>';
const base: MailMessage = { to: 'ada@example.com', subject: 'Hi', text: 'Hello' };

function mailer(extra: Partial<ConstructorParameters<typeof Mailer>[0]> = {}) {
  const outbox = testTransport();

  return { outbox, mailer: new Mailer({ from: FROM, transport: outbox, ...extra }) };
}

async function issuesOf(promise: Promise<unknown>): Promise<readonly string[]> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );

  expect(error).toBeInstanceOf(MailValidationError);

  return (error as MailValidationError).issues;
}

describe('message validation', () => {
  test('no recipients, no subject, no body', async () => {
    const { mailer: m, outbox } = mailer();
    const issues = await issuesOf(m.send({ to: [], subject: ' ' } as MailMessage));

    expect(issues).toEqual([
      'to: no recipients',
      'subject: required',
      'no body: give `html`, `text` or `react`',
    ]);
    expect(outbox.calls).toBe(0);
  });

  test('no sender without a default from', async () => {
    const m = new Mailer({ transport: testTransport() });

    expect(await issuesOf(m.send(base))).toEqual([
      'from: no sender (set `from` on the message or MailModule.forRoot({ from }))',
    ]);
  });

  test('CR/LF in subject, addresses, display names, headers and filenames is refused', async () => {
    const { mailer: m, outbox } = mailer();
    const issues = await issuesOf(
      m.send({
        to: ['ok@example.com', 'x@example.com\r\nBcc: victim@example.com'],
        cc: { name: 'Eve\nBcc: v@example.com', address: 'eve@example.com' },
        subject: 'Hi\r\nBcc: victim@example.com',
        text: 'body',
        headers: { 'X-Ok': 'fine', 'X-Bad': 'a\r\nBcc: victim@example.com', 'Bad Name': 'x' },
        attachments: [{ filename: 'a\n.txt', content: 'x' }],
      }),
    );

    expect(issues).toHaveLength(6);
    expect(issues.filter((i) => i.includes('line break'))).toHaveLength(5);
    expect(issues).toContain('headers: "Bad Name" is not a valid header name');
    expect(outbox.calls).toBe(0);
  });

  test('addresses: display names parsed, lists must be arrays, junk refused', async () => {
    const { mailer: m } = mailer();
    const prepared = await m.prepare({
      ...base,
      from: '"Acme, Inc." <hello@acme.dev>',
      to: ['Ada Lovelace <ada@example.com>', { name: 'Grace', address: 'grace@example.com' }],
      replyTo: 'support@acme.dev',
    });

    expect(prepared.from).toEqual({ name: 'Acme, Inc.', address: 'hello@acme.dev' });
    expect(prepared.to).toEqual([
      { name: 'Ada Lovelace', address: 'ada@example.com' },
      { name: 'Grace', address: 'grace@example.com' },
    ]);
    expect(prepared.replyTo).toEqual([{ address: 'support@acme.dev' }]);
    expect(formatAddress(prepared.from)).toBe('"Acme, Inc." <hello@acme.dev>');
    expect(formatAddress(prepared.to[0]!)).toBe('Ada Lovelace <ada@example.com>');

    expect(await issuesOf(m.send({ ...base, to: 'a@example.com, b@example.com' }))).toEqual([
      'to: "a@example.com, b@example.com" is not an email address (pass several addresses as an array)',
    ]);
    expect(await issuesOf(m.send({ ...base, to: ['nope', 42 as never] }))).toEqual([
      'to[0]: "nope" is not an email address',
      'to[1]: expected an address string or { name?, address }, got number 42',
    ]);
  });

  test('an unquoted display name with , ; or @ is refused (it would hide a recipient)', async () => {
    const { mailer: m, outbox } = mailer();

    for (const to of ['a@x.com, Bob <b@y.com>', 'a@x.com <b@y.com>', 'a@x.com; Bob <b@y.com>']) {
      const issues = await issuesOf(m.send({ ...base, to }));

      expect(issues).toHaveLength(1);
      expect(issues[0]).toContain('must be quoted');
    }

    const prepared = await m.prepare({ ...base, to: '"Bob, Jr." <b@y.com>' });

    expect(prepared.to).toEqual([{ name: 'Bob, Jr.', address: 'b@y.com' }]);
    expect(outbox.calls).toBe(0);
  });

  test('Unicode line separators and C1 controls are refused like CR/LF', async () => {
    const { mailer: m } = mailer();

    for (const bad of ['\u2028', '\u2029', '\u0085', '\u0080', '\u009f']) {
      const issues = await issuesOf(
        m.send({
          to: { name: `Eve${bad}Bcc`, address: 'eve@example.com' },
          subject: `Hi${bad}there`,
          text: 'body',
          headers: { 'X-A': `a${bad}b` },
          tags: { kind: `k${bad}` },
          attachments: [{ filename: `a${bad}.txt`, content: 'x' }],
        }),
      );

      expect(issues).toHaveLength(5);
    }
  });

  test('idempotency keys must be 1-200 visible ASCII characters', async () => {
    const { mailer: m, outbox } = mailer();

    for (const idempotencyKey of ['', 'has space', 'line\nbreak', 'café', 'x'.repeat(201)]) {
      await expect(m.send(base, { idempotencyKey })).rejects.toBeInstanceOf(MailValidationError);
      await expect(m.sendBatch([base], { idempotencyKey })).rejects.toBeInstanceOf(
        MailValidationError,
      );
    }

    expect(outbox.calls).toBe(0);
    expect((await m.send(base, { idempotencyKey: 'welcome-user/123' })).idempotencyKey).toBe(
      'welcome-user/123',
    );
  });

  test('unknown outcomes are retried only on idempotent transports, or with retryUnknown', async () => {
    const unknown = () =>
      new MailTransportError('test', 'timed out', { retryable: true, delivery: 'unknown' });
    const plain = testTransport({ idempotent: false });
    const m = new Mailer({ from: FROM, transport: plain, retries: { retries: 2, minDelay: 1 } });

    plain.failNext(unknown());
    const error = (await m.send(base).catch((e: unknown) => e)) as MailSendError;

    expect(error).toMatchObject({ delivery: 'unknown', retrySafe: false });
    expect(plain.calls).toBe(1);

    const risky = testTransport({ idempotent: false });
    const m2 = new Mailer({
      from: FROM,
      transport: risky,
      retries: { retries: 2, minDelay: 1 },
      retryUnknown: true,
    });

    risky.failNext(unknown());
    expect((await m2.send(base)).attempts).toBe(2);

    const keyed = testTransport(); // idempotent by default
    const m3 = new Mailer({ from: FROM, transport: keyed, retries: { retries: 2, minDelay: 1 } });

    keyed.failNext(unknown());
    expect((await m3.send(base)).attempts).toBe(2);
  });

  test('a queued retry whose unknown-outcome transport is gone is not sent elsewhere', async () => {
    const { mailer: m, outbox } = mailer();
    const error = (await m
      .deliverJob({
        v: 1,
        idempotencyKey: 'k-1',
        message: { from: FROM, to: 'a@x.dev', subject: 's', text: 't', attachments: [] },
        unknownAt: Date.now(),
        unknownTransport: 'removed',
      })
      .catch((e: unknown) => e)) as MailSendError;

    expect(error).toBeInstanceOf(MailSendError);
    expect(error.message).toContain(
      "transport 'removed' that had an unknown outcome is no longer configured; not sending through another transport",
    );
    expect(error.retrySafe).toBe(false);
    expect(outbox.calls).toBe(0);
  });

  test('reserved headers, react with html, bad attachments', async () => {
    const { mailer: m } = mailer();
    const issues = await issuesOf(
      m.send({
        ...base,
        html: '<p>x</p>',
        react: template(Welcome, { name: 'A', url: 'https://x.dev' }),
        headers: { Bcc: 'spy@example.com' },
        attachments: [
          { content: new Uint8Array(1) },
          { filename: 'x.bin', content: 5 as never },
          { filename: 'y', content: 'y', contentType: 'nope' },
        ],
      }),
    );

    expect(issues).toEqual([
      'give either `react` or `html`, not both',
      "headers: set Bcc with the message's own field, not a header",
      'attachments[0].filename: required',
      'attachments[1].content: expected a string, Uint8Array, ArrayBuffer or Blob, got number 5',
      'attachments[2].contentType: "nope" is not a MIME type',
    ]);
  });

  test('transports validate what their provider would reject', async () => {
    const strict: MailTransport = {
      name: 'strict',
      send: async () => ({ id: '1' }),
      validate: (msg) => (msg.to.length > 1 ? ['strict: one recipient only'] : []),
    };
    const m = new Mailer({ from: FROM, transport: strict });

    expect(await issuesOf(m.send({ ...base, to: ['a@x.dev', 'b@x.dev'] }))).toEqual([
      'strict: one recipient only',
    ]);
  });
});

describe('attachments', () => {
  test('strings, base64, bytes, ArrayBuffer and Bun.file()', async () => {
    const path = `${import.meta.dir}/fixtures/mail/welcome.tsx`;
    const { mailer: m, outbox } = mailer();

    await m.send({
      ...base,
      attachments: [
        { filename: 'a.txt', content: 'héllo' },
        { filename: 'b.bin', content: 'AQID', encoding: 'base64' },
        { filename: 'c.bin', content: new Uint8Array([4, 5]), contentType: 'application/x-c' },
        { filename: 'd.bin', content: new Uint8Array([6]).buffer },
        { content: Bun.file(path), contentId: 'logo' },
      ],
    });
    const [a, b, c, d, e] = outbox.last!.attachments;

    expect(new TextDecoder().decode(a!.content)).toBe('héllo');
    expect(a!.contentType).toBe('application/octet-stream');
    expect([...b!.content]).toEqual([1, 2, 3]);
    expect(c).toEqual({
      filename: 'c.bin',
      content: new Uint8Array([4, 5]),
      contentType: 'application/x-c',
    });
    expect([...d!.content]).toEqual([6]);
    expect(e!.filename).toBe('welcome.tsx');
    expect(e!.contentId).toBe('logo');
    expect(new TextDecoder().decode(e!.content)).toBe(await Bun.file(path).text());
  });
});

describe('React Email templates', () => {
  test('JSX element renders to html and plain text', async () => {
    const { mailer: m, outbox } = mailer();

    await m.send({
      to: 'ada@example.com',
      subject: 'Welcome',
      react: welcomeElement({ name: 'Ada', url: 'https://example.com/start', plan: 'pro' }),
    });
    const sent = outbox.last!;

    expect(sent.html).toStartWith('<!DOCTYPE html');
    expect(sent.html).toContain('Welcome, <!-- -->Ada<!-- -->!');
    expect(sent.html).toContain('href="https://example.com/start"');
    expect(sent.html).toContain('Only in the HTML part.');
    expect(sent.text).toContain('WELCOME, ADA!');
    expect(sent.text).toContain('You are on the pro plan.');
    expect(sent.text).toContain('Get started https://example.com/start');
    expect(sent.text).not.toContain('Only in the HTML part.'); // data-skip-in-text
  });

  test('template() renders the same, and an explicit text wins', async () => {
    const { mailer: m, outbox } = mailer();

    await m.send({
      to: 'ada@example.com',
      subject: 'Welcome',
      react: template(Welcome, { name: 'Ada', url: 'https://example.com/start' }),
      text: 'Custom text',
    });
    expect(outbox.last!.html).toContain('You are on the <!-- -->free<!-- --> plan.');
    expect(outbox.last!.text).toBe('Custom text');
  });

  test('render options: pretty, no generated text', async () => {
    const { mailer: m, outbox } = mailer({ render: { pretty: true, plainText: false } });

    await m.send({
      to: 'ada@example.com',
      subject: 'Welcome',
      react: template(Welcome, { name: 'Ada', url: 'https://x.dev' }),
    });
    expect(outbox.last!.html).toContain('\n');
    expect(outbox.last!.text).toBeUndefined();
  });

  test('template props are type-checked', () => {
    // @ts-expect-error: missing required prop `url`
    template(Welcome, { name: 'Ada' });
    // @ts-expect-error: wrong type for `plan`
    template(Welcome, { name: 'Ada', url: 'x', plan: 'gold' });
    // @ts-expect-error: unknown prop
    template(Welcome, { name: 'Ada', url: 'x', nope: 1 });
    // @ts-expect-error: `react` takes an element or template(), not a component
    const bad: MailMessage = { to: 'a@x.dev', subject: 's', react: Welcome };

    expect(bad).toBeDefined();
    expect(() => template('Welcome' as never, {})).toThrow(/React component/);
  });
});

describe('message typing', () => {
  test('required fields and field types are checked at compile time', () => {
    const { mailer: m } = mailer();

    const typed = async () => {
      // @ts-expect-error: `to` is required
      await m.send({ subject: 's', text: 't' });
      // @ts-expect-error: `subject` is required
      await m.send({ to: 'a@x.dev', text: 't' });
      // @ts-expect-error: attachments need content
      await m.send({ ...base, attachments: [{ filename: 'x' }] });
      // @ts-expect-error: header values are strings
      await m.send({ ...base, headers: { 'X-N': 1 } });
      const r: SendResult = await m.send(base);

      return r.transport;
    };

    expect(typed).toBeFunction();
  });
});

describe('test transport', () => {
  test('records rendered messages with ids and idempotency keys', async () => {
    const { mailer: m, outbox } = mailer();
    const r1 = await m.send({ ...base, cc: 'cc@example.com', tags: { kind: 'welcome' } });
    const r2 = await m.send({ ...base, to: 'grace@example.com' }, { idempotencyKey: 'k-2' });

    expect(r1).toMatchObject({ id: 'test-1', transport: 'test', attempts: 1 });
    expect(r2.idempotencyKey).toBe('k-2');
    expect(outbox.sent).toHaveLength(2);
    expect(outbox.to('CC@example.com')).toHaveLength(1);
    expect(outbox.last!.idempotencyKey).toBe('k-2');
    expect(outbox.sent[0]!.tags).toEqual({ kind: 'welcome' });
    expect(outbox.sent[0]!.from).toEqual({ name: 'Acme', address: 'hello@acme.dev' });
    outbox.clear();
    expect(outbox.sent).toHaveLength(0);
  });

  test('failNext simulates provider failures', async () => {
    const { mailer: m, outbox } = mailer({ retries: 0 });

    outbox.failNext(
      new MailTransportError('test', 'HTTP 422', {
        status: 422,
        providerMessage: 'bad address',
      }),
    );
    const error = (await m.send(base).catch((e: unknown) => e)) as MailSendError;

    expect(error).toBeInstanceOf(MailSendError);
    expect(error).toMatchObject({ transport: 'test', status: 422, providerMessage: 'bad address' });
    expect(error.permanent).toBe(true);
    expect(await m.send(base)).toMatchObject({ id: 'test-1' });
  });

  test('log transport logs one line per message', async () => {
    const lines: string[] = [];
    const m = new Mailer({ from: FROM, transport: logTransport({ logger: (l) => lines.push(l) }) });
    const r = await m.send({
      ...base,
      html: '<p>Hello</p>',
      attachments: [{ filename: 'a.txt', content: 'abc', contentType: 'text/plain' }],
    });

    expect(r.id).toBe('log-1');
    expect(lines).toEqual([
      '[bunavel:mail] log-1 from=Acme <hello@acme.dev> to=ada@example.com subject="Hi" [html 12 B; text; a.txt (text/plain, 3 B)]',
    ]);
  });
});

describe('sendBatch', () => {
  test('one batch call when the transport supports it', async () => {
    const { mailer: m, outbox } = mailer();
    const results = await m.sendBatch(
      ['a', 'b', 'c'].map((n) => ({ ...base, to: `${n}@example.com` })),
    );

    expect(results.map((r) => r.id)).toEqual(['test-1', 'test-2', 'test-3']);
    expect(outbox.calls).toBe(1);
    expect(outbox.sent.every((s) => s.batch)).toBe(true);
  });

  test('chunks by batchLimit; unsupported messages and batch-less transports go one by one', async () => {
    const outbox = testTransport();

    Object.assign(outbox, {
      batchLimit: 2,
      supportsBatch: (msg: { attachments: readonly unknown[] }) => msg.attachments.length === 0,
    });
    const m = new Mailer({ from: FROM, transport: outbox });
    const messages: MailMessage[] = [
      { ...base, to: 'a@x.dev' },
      { ...base, to: 'b@x.dev', attachments: [{ filename: 'f.txt', content: 'f' }] },
      { ...base, to: 'c@x.dev' },
      { ...base, to: 'd@x.dev' },
    ];
    const results = await m.sendBatch(messages);

    expect(results).toHaveLength(4);
    expect(outbox.calls).toBe(3); // [a, c], [d], b alone
    expect(outbox.sent.filter((s) => !s.batch).map((s) => s.to[0]!.address)).toEqual(['b@x.dev']);

    const single = testTransport({ batch: false });
    const m2 = new Mailer({ from: FROM, transport: single });

    await m2.sendBatch(messages);
    expect(single.calls).toBe(4);
  });

  test('validates every message before sending any', async () => {
    const { mailer: m, outbox } = mailer();
    const issues = await issuesOf(
      m.sendBatch([base, { ...base, to: [] }, { ...base, subject: '' }]),
    );

    expect(issues).toEqual(['messages[1]: to: no recipients', 'messages[2]: subject: required']);
    expect(outbox.calls).toBe(0);
    expect(await m.sendBatch([])).toEqual([]);
  });

  test('partial failures reject with MailBatchError holding every result', async () => {
    const { mailer: m, outbox } = mailer({ retries: 0 });

    outbox.failNext(new MailTransportError('test', 'refused', { status: 422 }));
    Object.assign(outbox, { sendBatch: undefined });
    const error = (await m
      .sendBatch([base, { ...base, to: 'b@x.dev' }])
      .catch((e: unknown) => e)) as MailBatchError;

    expect(error).toBeInstanceOf(MailBatchError);
    expect(error.results[0]).toBeInstanceOf(MailError);
    expect((error.results[1] as SendResult).id).toBe('test-1');
    expect(error.failed.map((f) => f.index)).toEqual([0]);
  });
});

describe('MailModule', () => {
  test('forRoot: inject(Mailer) anywhere', async () => {
    const outbox = testTransport();

    class Signup {
      private readonly mailer = inject(Mailer);
      welcome(to: string) {
        return this.mailer.send({
          to,
          subject: 'Welcome',
          react: template(Welcome, { name: 'Ada', url: 'https://x.dev' }),
        });
      }
    }
    @Module({ providers: [Signup], exports: [Signup] })
    class Feature {}
    @Module({ imports: [MailModule.forRoot({ from: FROM, transport: outbox }), Feature] })
    class App {}
    const app = await start(App);

    await app.get(Signup).welcome('ada@example.com');
    expect(outbox.last!.subject).toBe('Welcome');
    expect(outbox.last!.text).toContain('WELCOME, ADA!');
  });

  test('forRootAsync reads options from DI', async () => {
    const outbox = testTransport();
    const SETTINGS = new InjectionToken<{ from: string }>('SETTINGS');

    @Module({ providers: [{ provide: SETTINGS, useValue: { from: FROM } }], exports: [SETTINGS] })
    class Settings {}
    @Module({
      imports: [
        MailModule.forRootAsync({
          imports: [Settings],
          inject: [SETTINGS],
          useFactory: async (s: { from: string }) => ({ from: s.from, transport: outbox }),
        }),
      ],
    })
    class App {}
    const app = await start(App);

    await app.get(Mailer).send(base);
    expect(outbox.last!.from.address).toBe('hello@acme.dev');
    expect(app.get(MAIL_OPTIONS).from).toBe(FROM);
  });

  test('forRoot validates its options', () => {
    expect(() => MailModule.forRoot({} as never)).toThrow(/a transport is required/);
    expect(() => MailModule.forRoot({ transports: [testTransport(), testTransport()] })).toThrow(
      /two transports are named "test"/,
    );
    expect(() => MailModule.forRoot({ transport: testTransport(), from: 'nope' })).toThrow(
      /"nope" is not an email address/,
    );
    expect(() => MailModule.forRoot({ transport: testTransport(), retries: -1 })).toThrow(
      /retries must be an integer/,
    );
    expect(() => MailModule.forRoot({ transport: testTransport(), timeout: -5 })).toThrow(
      /timeout must be a number/,
    );
    expect(() =>
      MailModule.forRoot({ transport: testTransport(), queue: { name: 'a:b' } }),
    ).toThrow(/queue.name/);
  });

  test('queue() without a configured queue is a clear error', async () => {
    const { mailer: m } = mailer();

    await expect(m.queue(base)).rejects.toThrow(/mailer.queue\(\) needs a queue/);
  });

  test('queue without QueueModule.forRoot() fails boot, naming it', async () => {
    @Module({
      imports: [MailModule.forRoot({ from: FROM, transport: testTransport(), queue: true })],
    })
    class App {}
    await expect(start(App)).rejects.toThrow(/QueueModule.forRoot\(\) config "default"/);
  });

  test('transports are closed on shutdown', async () => {
    let closed = 0;
    const t: MailTransport = { name: 'c', send: async () => ({}), close: () => void closed++ };

    @Module({ imports: [MailModule.forRoot({ from: FROM, transport: t })] })
    class App {}
    const app = await start(App);

    await app.close();
    apps.length = 0;
    expect(closed).toBe(1);
  });
});
