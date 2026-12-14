import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { testTransport } from 'bunavel/mail';
import { request, type TestingModule } from 'bunavel/testing';
import { UsersRepository } from '../src/users/users.repository';
import { REDIS_URL, boot, deleteKeys, runPrefix, until } from './helpers';

describe.skipIf(!REDIS_URL)('sign-up and unsubscribe (TEST_REDIS_URL)', () => {
  const prefix = runPrefix('users');
  const outbox = testTransport();
  let app: TestingModule;

  beforeAll(async () => {
    app = await boot(prefix, outbox);
  });

  afterAll(async () => {
    await app?.close();
    await deleteKeys(prefix);
  });

  test('signing up answers at once, and the worker sends the welcome email', async () => {
    const body = await request(app)
      .post('/users')
      .send({ name: 'Ada', email: ' Ada@Example.com ' })
      .expect(201)
      .json<{ user: { id: number; email: string }; welcomeJobId: string }>();

    expect(body.user.email).toBe('ada@example.com');
    expect(body.welcomeJobId).toBeString();

    await until(() => outbox.sent.length === 1);
    const mail = outbox.last!;

    expect(mail.subject).toBe('Welcome to Acme, Ada');
    expect(mail.idempotencyKey).toBe(`welcome-${body.user.id}`);
    expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  test('the same email twice at once: one sign-up, one 409, one welcome', async () => {
    const responses = await Promise.all(
      [1, 2].map(() => request(app).post('/users').send({ name: 'Grace', email: 'g@ex.com' })),
    );

    expect(responses.map((res) => res.status).sort()).toEqual([201, 409]);
    await until(() => outbox.to('g@ex.com').length === 1);
    await Bun.sleep(100);
    expect(outbox.to('g@ex.com')).toHaveLength(1);
  });

  const unsubscribePath = (address: string) => {
    const link = new URL(outbox.to(address)[0]!.headers['List-Unsubscribe']!.slice(1, -1));

    return `${link.pathname}${link.search}`;
  };

  test("a token can't be moved to another user, or forged", async () => {
    const adaToken = new URL(unsubscribePath('ada@example.com'), 'http://x').searchParams.get(
      'token',
    )!;
    const graceId = Number(unsubscribePath('g@ex.com').match(/token=(\d+)\./)![1]);

    await request(app)
      .post(`/unsubscribe?token=${adaToken.replace(/^\d+\./, `${graceId}.`)}`)
      .expect(404);
    await request(app)
      .post(`/unsubscribe?token=${graceId}.${'A'.repeat(43)}`)
      .expect(404);
    await request(app).post('/unsubscribe?token=<script>').expect(400);
    expect(app.get(UsersRepository).findById(graceId)?.digest).toBe(true);
  });

  test('the unsubscribe link from the email turns the digest off', async () => {
    const path = unsubscribePath('ada@example.com');
    const adaId = Number(path.match(/token=(\d+)\./)![1]);

    // GET only shows the button; nothing changes yet.
    const page = await request(app).get(path).expect(200).text();

    expect(page).toContain('<form method="post"');
    expect(app.get(UsersRepository).findById(adaId)?.digest).toBe(true);

    await request(app).post(path).expect(200);
    expect(app.get(UsersRepository).findById(adaId)?.digest).toBe(false);
  });

  test("a mail client's one-click unsubscribe (RFC 8058) works", async () => {
    const path = unsubscribePath('g@ex.com');
    const graceId = Number(path.match(/token=(\d+)\./)![1]);

    // What the client sends: a form-encoded POST to the List-Unsubscribe URL.
    await request(app)
      .post(path)
      .set('content-type', 'application/x-www-form-urlencoded')
      .send('List-Unsubscribe=One-Click')
      .expect(200);
    expect(app.get(UsersRepository).findById(graceId)?.digest).toBe(false);
  });
});

describe.skipIf(!REDIS_URL)('names the mailer would refuse (TEST_REDIS_URL)', () => {
  const prefix = runPrefix('names');
  const outbox = testTransport();
  let app: TestingModule;

  beforeAll(async () => {
    app = await boot(prefix, outbox);
  });

  afterAll(async () => {
    await app?.close();
    await deleteKeys(prefix);
  });

  test('a control character in the name is refused before anything is stored', async () => {
    const res = await request(app)
      .post('/users')
      .send({ name: 'Eve\r\nBcc: all@ex.com', email: 'eve@ex.com' })
      .expect(400)
      .json<{ issues: { in: string; path: string; message: string }[] }>();

    // Refused by the schema, before the user is inserted.
    expect(res.issues).toEqual([
      { in: 'body', path: 'name', message: 'Must not contain control characters' },
    ]);
    expect(app.get(UsersRepository).findById(1)).toBeNull();
  });

  test('a name only the mailer refuses leaves no account behind', async () => {
    // U+2028 isn't a control character, but the mailer refuses it in an address.
    const res = await request(app)
      .post('/users')
      .send({ name: 'Eve\u2028Smith', email: 'eve@ex.com' })
      .expect(400)
      .json<{ message: string }>();

    expect(res.message).toContain('Invalid mail message');
    // Not stored: the same email can sign up again with a valid name.
    await request(app).post('/users').send({ name: 'Eve', email: 'eve@ex.com' }).expect(201);
    await until(() => outbox.sent.length === 1);
    expect(outbox.last?.subject).toBe('Welcome to Acme, Eve');
  });
});

describe.skipIf(!REDIS_URL)('sign-up rate limit (TEST_REDIS_URL)', () => {
  const prefix = runPrefix('limit');
  let app: TestingModule;

  beforeAll(async () => {
    app = await boot(prefix);
  });

  afterAll(async () => {
    await app?.close();
    await deleteKeys(prefix);
  });

  test('the sixth sign-up in an hour from one client is refused', async () => {
    for (let i = 1; i <= 5; i++)
      await request(app)
        .post('/users')
        .send({ name: `User ${i}`, email: `user${i}@ex.com` })
        .expect(201);

    await request(app)
      .post('/users')
      .send({ name: 'User 6', email: 'user6@ex.com' })
      .expect(429)
      .expect('retry-after', /^\d+$/);
    expect(app.get(UsersRepository).findById(6)).toBeNull();
  });
});
