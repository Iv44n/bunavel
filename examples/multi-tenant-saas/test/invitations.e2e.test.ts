import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { testTransport } from 'bunavel/mail';
import { Sql } from 'bunavel/sql';
import { request, type TestingModule } from 'bunavel/testing';
import {
  PG_URL,
  bootApp,
  createDatabase,
  createOrg,
  dropDatabase,
  restoreEnv,
  signUp,
  tokenFrom,
  type Session,
} from './support';

describe.skipIf(!PG_URL)('email invitations (TEST_PG_URL)', () => {
  const outbox = testTransport();
  let app: TestingModule;
  let dbName: string;
  let ada: Session;
  let acme: string;
  let n = 0;

  const invite = (email: string, role = 'member', by = ada) =>
    request(app).post(`/orgs/${acme}/invitations`).set(by.auth).send({ email, role });
  const accept = (user: Session, token: string) =>
    request(app).post('/invitations/accept').set(user.auth).send({ token });
  // A fresh user per test, so tests don't depend on each other.
  const newUser = () => signUp(app, `user${++n}`);

  beforeAll(async () => {
    const db = await createDatabase('invites');

    dbName = db.name;
    process.env.AUTH_RATE_LIMIT = '1000';
    app = await bootApp(db.url, outbox);
    ada = await signUp(app, 'Ada');
    acme = await createOrg(app, ada, 'Acme <Labs>');
  });

  afterAll(async () => {
    await app?.close();
    await dropDatabase(dbName);
    restoreEnv();
  });

  beforeEach(() => outbox.clear());

  test('an admin invites by email; the invitee accepts and joins with that role', async () => {
    const grace = await newUser();

    await invite(grace.email, 'admin').expect(201);

    const mail = outbox.last!;

    expect(mail.to).toEqual([{ address: grace.email }]);
    expect(mail.subject).toBe('Ada invited you to Acme <Labs>');
    expect(mail.text).toContain('http://localhost:5173/invitations/accept?token=');
    // User input is escaped in the HTML part.
    expect(mail.html).toContain('<strong>Acme &lt;Labs&gt;</strong>');

    const joined = await accept(grace, tokenFrom(outbox, grace.email)).expect(200).json();

    expect(joined).toEqual({ orgId: acme, role: 'admin' });
    await request(app).get(`/orgs/${acme}/projects`).set(grace.auth).expect(200);
  });

  test('the token works once', async () => {
    const user = await newUser();

    await invite(user.email).expect(201);

    const token = tokenFrom(outbox, user.email);

    await accept(user, token).expect(200);
    await accept(user, token).expect(404);
  });

  test('only the invited email can accept', async () => {
    const [invitee, other] = [await newUser(), await newUser()];

    await invite(invitee.email).expect(201);
    await accept(other, tokenFrom(outbox, invitee.email)).expect(403);
    await request(app).get(`/orgs/${acme}`).set(other.auth).expect(404);
  });

  test('a wrong secret, a malformed token and an expired invitation are refused', async () => {
    const user = await newUser();

    await invite(user.email).expect(201);

    const token = tokenFrom(outbox, user.email);
    const [id] = token.split('.');

    await accept(user, `${id}.${'x'.repeat(43)}`).expect(404);
    await accept(user, 'nope').expect(400);

    await app.get(Sql)`update invitations set expires_at = now() - interval '1 second'
      where id = ${id!}`;
    await accept(user, token).expect(404);
  });

  test('inviting again replaces the open invitation and its link', async () => {
    const user = await newUser();

    await invite(user.email).expect(201);

    const first = tokenFrom(outbox, user.email);

    await invite(user.email, 'admin').expect(201);

    const second = tokenFrom(outbox, user.email);
    const open = await request(app)
      .get(`/orgs/${acme}/invitations`)
      .set(ada.auth)
      .json<{ email: string; role: string }[]>();

    expect(open.filter((i) => i.email === user.email)).toEqual([
      expect.objectContaining({ role: 'admin' }),
    ]);
    await accept(user, first).expect(404);
    await accept(user, second).expect(200, { orgId: acme, role: 'admin' });
  });

  test('two concurrent accepts of one invitation: exactly one succeeds', async () => {
    const user = await newUser();

    await invite(user.email).expect(201);

    const token = tokenFrom(outbox, user.email);
    const results = await Promise.all(
      Array.from({ length: 5 }, async () => (await accept(user, token)).status),
    );

    expect(results.filter((s) => s === 200)).toHaveLength(1);
    expect(results.filter((s) => s === 404)).toHaveLength(4);
  });

  test('concurrent invitations of one email leave one open invitation', async () => {
    const user = await newUser();
    const statuses = await Promise.all(
      Array.from({ length: 5 }, async () => (await invite(user.email)).status),
    );

    expect(statuses).toEqual([201, 201, 201, 201, 201]);

    const open = await request(app)
      .get(`/orgs/${acme}/invitations`)
      .set(ada.auth)
      .json<{ email: string }[]>();

    expect(open.filter((i) => i.email === user.email)).toHaveLength(1);
  });

  test('members can’t invite, and members can’t be invited twice', async () => {
    const member = await newUser();

    await invite(member.email).expect(201);
    await accept(member, tokenFrom(outbox, member.email)).expect(200);
    await invite('someone@example.com', 'member', member).expect(403);
    await invite(member.email).expect(409);
    expect(outbox.to('someone@example.com')).toHaveLength(0);
  });
});
