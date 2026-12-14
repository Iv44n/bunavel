import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { testTransport } from 'bunavel/mail';
import { getTransactionHostToken } from 'bunavel/drizzle';
import { request, type TestingModule } from 'bunavel/testing';
import { eq } from 'drizzle-orm';
import { AuditService } from '../src/audit/audit.service';
import { auditEvents, organizations } from '../src/database/schema';
import {
  PG_URL,
  addMember,
  bootApp,
  closeApp,
  createOrg,
  dbOf,
  inRollback,
  signUp,
  type Session,
} from './support/app';

type Member = { userId: string; role: string };

describe.skipIf(!PG_URL)('accounts, organizations and roles (TEST_PG_URL)', () => {
  const outbox = testTransport();
  let app: TestingModule;
  let ada: Session; // owner
  let lin: Session; // admin
  let mia: Session; // member
  let acme: string;

  beforeAll(async () => {
    process.env.AUTH_RATE_LIMIT = '1000';
    app = await bootApp(outbox);
    [ada, lin, mia] = [
      await signUp(app, 'Ada'),
      await signUp(app, 'Lin'),
      await signUp(app, 'Mia'),
    ];
    acme = await createOrg(app, ada, 'Acme');
    await addMember(app, outbox, acme, ada, lin, 'admin');
    await addMember(app, outbox, acme, lin, mia, 'member');
  });

  afterAll(() => closeApp(app));

  test('login checks the password; logout ends the session', () =>
    inRollback(app, async () => {
      await request(app)
        .post('/auth/login')
        .send({ email: 'ada@example.com', password: 'wrong password' })
        .expect(401);
      await request(app)
        .post('/auth/login')
        .send({ email: 'nobody@example.com', password: 'correct horse battery' })
        .expect(401);

      const { token } = await request(app)
        .post('/auth/login')
        .send({ email: 'ADA@example.com ', password: 'correct horse battery' })
        .expect(200)
        .json<{ token: string }>();
      const auth = { authorization: `Bearer ${token}` };

      await request(app).get('/auth/me').set(auth).expect(200);
      await request(app).post('/auth/logout').set(auth).expect(204);
      await request(app).get('/auth/me').set(auth).expect(401);
    }));

  // Committed, not in inRollback(): the transaction under test must really roll back alone.
  test('a change that rolls back leaves no audit entry behind', async () => {
    const db = dbOf(app);
    const count = () => db.$count(auditEvents, eq(auditEvents.orgId, acme));
    const before = await count();

    // The way every service records: in the change's transaction, which then fails.
    const failed = app.get(getTransactionHostToken()).withTransaction(async () => {
      await db.update(organizations).set({ name: 'Renamed' }).where(eq(organizations.id, acme));
      await app.get(AuditService).record({
        orgId: acme,
        actorId: ada.id,
        action: 'org.created',
        target: `org:${acme}`,
      });
      throw new Error('the change failed');
    });

    await expect(failed).rejects.toThrow('the change failed');
    expect(await count()).toBe(before);
    expect(
      await request(app).get(`/orgs/${acme}`).set(ada.auth).json<{ name: string }>(),
    ).toMatchObject({ name: 'Acme' });
  });

  test('an email signs up once', () =>
    inRollback(app, async () => {
      await request(app)
        .post('/auth/signup')
        .send({ email: 'ada@example.com', name: 'Ada 2', password: 'correct horse battery' })
        .expect(409);
    }));

  test('each user lists only their own organizations, with their role', () =>
    inRollback(app, async () => {
      const bob = await signUp(app, 'Bob');

      await createOrg(app, bob, 'Globex');

      const mine = await request(app)
        .get('/orgs')
        .set(mia.auth)
        .json<{ id: string; name: string; role: string }[]>();

      expect(mine).toEqual([{ id: acme, name: 'Acme', role: 'member' }]);
      await request(app).get(`/orgs/${acme}`).set(bob.auth).expect(404);
      await request(app).get(`/orgs/${acme}/members`).set(bob.auth).expect(404);
    }));

  test('only the owner changes roles, and never their own', () =>
    inRollback(app, async () => {
      await request(app)
        .patch(`/orgs/${acme}/members/${mia.id}`)
        .set(lin.auth)
        .send({ role: 'admin' })
        .expect(403);
      await request(app)
        .patch(`/orgs/${acme}/members/${ada.id}`)
        .set(ada.auth)
        .send({ role: 'member' })
        .expect(404);
      await request(app)
        .patch(`/orgs/${acme}/members/${mia.id}`)
        .set(ada.auth)
        .send({ role: 'owner' })
        .expect(400);

      const changed = await request(app)
        .patch(`/orgs/${acme}/members/${mia.id}`)
        .set(ada.auth)
        .send({ role: 'admin' })
        .expect(200)
        .json<Member>();

      expect(changed).toMatchObject({ userId: mia.id, role: 'admin' });
      await request(app)
        .patch(`/orgs/${acme}/members/${mia.id}`)
        .set(ada.auth)
        .send({ role: 'member' })
        .expect(200);
    }));

  test('removing needs a higher role than the member removed', () =>
    inRollback(app, async () => {
      await request(app).delete(`/orgs/${acme}/members/${lin.id}`).set(mia.auth).expect(403);
      await request(app).delete(`/orgs/${acme}/members/${ada.id}`).set(lin.auth).expect(403);
      await request(app).delete(`/orgs/${acme}/members/${mia.id}`).set(lin.auth).expect(204);

      const members = await request(app)
        .get(`/orgs/${acme}/members`)
        .set(ada.auth)
        .json<Member[]>();

      expect(members.map((m) => m.role)).toEqual(['owner', 'admin']);
      // Mia's access ended with her membership.
      await request(app).get(`/orgs/${acme}/projects`).set(mia.auth).expect(404);
    }));
});
