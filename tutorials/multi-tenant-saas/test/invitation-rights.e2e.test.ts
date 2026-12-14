import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { testTransport } from 'bunavel/mail';
import { request, type TestingModule } from 'bunavel/testing';
import { eq, sql } from 'drizzle-orm';
import { hashToken } from '../src/common/tokens';
import { invitations, sessions } from '../src/database/schema';
import {
  PG_URL,
  addMember,
  bootApp,
  closeApp,
  createOrg,
  dbOf,
  inRollback,
  signUp,
  tokenFrom,
  type Session,
} from './support/app';

describe.skipIf(!PG_URL)('who may invite, revoke and bring people in (TEST_PG_URL)', () => {
  const outbox = testTransport();
  let app: TestingModule;
  let ada: Session; // owner of Acme
  let lin: Session; // admin of Acme
  let acme: string;
  let n = 0;

  const invite = (by: Session, email: string, role: string) =>
    request(app).post(`/orgs/${acme}/invitations`).set(by.auth).send({ email, role });
  const accept = (user: Session) =>
    request(app)
      .post('/invitations/accept')
      .set(user.auth)
      .send({ token: tokenFrom(outbox, user.email) });
  const newUser = () => signUp(app, `rights${++n}`);

  beforeAll(async () => {
    process.env.AUTH_RATE_LIMIT = '1000';
    app = await bootApp(outbox);
    [ada, lin] = [await signUp(app, 'Ada'), await signUp(app, 'Lin')];
    acme = await createOrg(app, ada, 'Acme');
    await addMember(app, outbox, acme, ada, lin, 'admin');
  });

  afterAll(() => closeApp(app));

  beforeEach(() => outbox.clear());

  test('an admin invites members only; the owner invites admins too', () =>
    inRollback(app, async () => {
      const [a, b] = [await newUser(), await newUser()];

      await invite(lin, a.email, 'admin').expect(403);
      await invite(lin, a.email, 'member').expect(201);
      await invite(ada, b.email, 'admin').expect(201);
      expect(outbox.sent).toHaveLength(2);
    }));

  test('an admin can’t replace (and so downgrade) the owner’s open admin invitation', () =>
    inRollback(app, async () => {
      const user = await newUser();

      await invite(ada, user.email, 'admin').expect(201);
      await invite(lin, user.email, 'member').expect(403);
      await accept(user).expect(200, { orgId: acme, role: 'admin' });
    }));

  test('a revoked invitation stops working, and the revocation is audited', () =>
    inRollback(app, async () => {
      const user = await newUser();
      const { id } = await invite(lin, user.email, 'member').expect(201).json<{ id: string }>();

      await request(app).delete(`/orgs/${acme}/invitations/${id}`).set(lin.auth).expect(204);
      await accept(user).expect(404);
      await request(app).delete(`/orgs/${acme}/invitations/${id}`).set(lin.auth).expect(404);

      const [event] = await request(app)
        .get(`/orgs/${acme}/audit?limit=1`)
        .set(ada.auth)
        .json<{ action: string; target: string }[]>();

      expect(event).toMatchObject({ action: 'invitation.revoked', target: `invitation:${id}` });
    }));

  test('revoking needs a higher role than the invitation’s, in the same organization', () =>
    inRollback(app, async () => {
      const [user, bob] = [await newUser(), await signUp(app, `bob${++n}`)];
      const { id } = await invite(ada, user.email, 'admin').expect(201).json<{ id: string }>();
      const globex = await createOrg(app, bob, 'Globex');

      await request(app).delete(`/orgs/${acme}/invitations/${id}`).set(lin.auth).expect(403);
      await request(app).delete(`/orgs/${acme}/invitations/${id}`).set(bob.auth).expect(404);
      await request(app).delete(`/orgs/${globex}/invitations/${id}`).set(bob.auth).expect(404);
      await accept(user).expect(200);
    }));

  test('an invitation dies with its inviter’s rights: demoted or removed', () =>
    inRollback(app, async () => {
      const [demoted, removed, a, b] = [
        await newUser(),
        await newUser(),
        await newUser(),
        await newUser(),
      ];

      await addMember(app, outbox, acme, ada, demoted, 'admin');
      await addMember(app, outbox, acme, ada, removed, 'admin');
      await invite(demoted, a.email, 'member').expect(201);
      await invite(removed, b.email, 'member').expect(201);

      await request(app)
        .patch(`/orgs/${acme}/members/${demoted.id}`)
        .set(ada.auth)
        .send({ role: 'member' })
        .expect(200);
      await request(app).delete(`/orgs/${acme}/members/${removed.id}`).set(ada.auth).expect(204);

      await accept(a).expect(404);
      await accept(b).expect(404);
      await request(app).get(`/orgs/${acme}`).set(a.auth).expect(404);
    }));

  test('once the owner’s admin invitation has expired, an admin may invite that email', () =>
    inRollback(app, async () => {
      const user = await newUser();
      const { id } = await invite(ada, user.email, 'admin').expect(201).json<{ id: string }>();

      await dbOf(app)
        .update(invitations)
        .set({ expiresAt: sql`now() - interval '1 second'` })
        .where(eq(invitations.id, id));
      await invite(lin, user.email, 'member').expect(201);
      await accept(user).expect(200, { orgId: acme, role: 'member' });
    }));

  test('the open list hides invitations whose inviter lost the rank', () =>
    inRollback(app, async () => {
      const [inviter, invitee] = [await newUser(), await newUser()];

      await addMember(app, outbox, acme, ada, inviter, 'admin');
      await invite(inviter, invitee.email, 'member').expect(201);

      const open = () =>
        request(app)
          .get(`/orgs/${acme}/invitations`)
          .set(ada.auth)
          .json<{ email: string }[]>()
          .then((list) => list.map((i) => i.email));

      expect(await open()).toContain(invitee.email);
      await request(app)
        .patch(`/orgs/${acme}/members/${inviter.id}`)
        .set(ada.auth)
        .send({ role: 'member' })
        .expect(200);
      expect(await open()).not.toContain(invitee.email);
    }));

  test('only hashes are stored: of session tokens and invitation secrets', () =>
    inRollback(app, async () => {
      const db = dbOf(app);
      const user = await newUser();
      const sessionToken = user.auth.authorization.slice('Bearer '.length);
      const stored = await db.select({ tokenHash: sessions.tokenHash }).from(sessions);

      expect(stored.map((s) => s.tokenHash)).toContain(hashToken(sessionToken));
      expect(stored.map((s) => s.tokenHash)).not.toContain(sessionToken);

      await invite(ada, user.email, 'member').expect(201);

      const [id, secret] = tokenFrom(outbox, user.email).split('.') as [string, string];
      const [row] = await db.select().from(invitations).where(eq(invitations.id, id));

      expect(row!.tokenHash).toBe(hashToken(secret));
      expect(JSON.stringify(row)).not.toContain(secret);
    }));
});
