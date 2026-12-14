import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { testTransport } from 'bunavel/mail';
import { Sql } from 'bunavel/sql';
import { request, type TestingModule } from 'bunavel/testing';
import type { SQL } from 'bun';
import { AuditService } from '../src/audit/audit.service';
import type { AuditEntry } from '../src/audit/interfaces/audit-event.interface';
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

/** The real audit log, which can be told to fail its next writes. */
class FailingAuditService extends AuditService {
  failing = false;

  override async record(db: SQL, entry: AuditEntry): Promise<void> {
    if (this.failing) throw new Error('the audit log is down');

    await super.record(db, entry);
  }
}

describe.skipIf(!PG_URL)('a change commits only with its audit entry (TEST_PG_URL)', () => {
  const outbox = testTransport();
  let app: TestingModule;
  let audit: FailingAuditService;
  let dbName: string;
  let ada: Session;
  let acme: string;

  const count = async (table: 'organizations' | 'projects' | 'memberships') =>
    Number((await app.get(Sql)`select count(*) from ${app.get(Sql)(table)}`)[0].count);

  beforeAll(async () => {
    const db = await createDatabase('atomic');

    dbName = db.name;
    process.env.AUTH_RATE_LIMIT = '1000';
    app = await bootApp(db.url, outbox, (builder) =>
      builder.overrideProvider(AuditService).useClass(FailingAuditService),
    );
    audit = app.get(AuditService) as FailingAuditService;
    ada = await signUp(app, 'Ada');
    acme = await createOrg(app, ada, 'Acme');
  });

  afterEach(() => {
    audit.failing = false;
  });

  afterAll(async () => {
    await app?.close();
    await dropDatabase(dbName);
    restoreEnv();
  });

  test('creating an organization rolls back when its audit entry fails', async () => {
    const [orgs, memberships] = [await count('organizations'), await count('memberships')];

    audit.failing = true;
    await request(app).post('/orgs').set(ada.auth).send({ name: 'Ghost' }).expect(500);
    expect(await count('organizations')).toBe(orgs);
    expect(await count('memberships')).toBe(memberships);
  });

  test('creating and updating a project roll back too', async () => {
    const projects = `/orgs/${acme}/projects`;

    audit.failing = true;
    await request(app).post(projects).set(ada.auth).send({ name: 'Ghost' }).expect(500);
    expect(await count('projects')).toBe(0);

    audit.failing = false;

    const { id } = await request(app)
      .post(projects)
      .set(ada.auth)
      .send({ name: 'Real' })
      .expect(201)
      .json<{ id: string }>();

    audit.failing = true;
    await request(app)
      .patch(`${projects}/${id}`)
      .set(ada.auth)
      .send({ name: 'Renamed' })
      .expect(500);
    audit.failing = false;
    expect(
      await request(app).get(`${projects}/${id}`).set(ada.auth).json<{ name: string }>(),
    ).toMatchObject({ name: 'Real' });
  });

  test('a failed accept leaves the invitation open, so it still works', async () => {
    const bob = await signUp(app, 'Bob');

    await request(app)
      .post(`/orgs/${acme}/invitations`)
      .set(ada.auth)
      .send({ email: bob.email, role: 'member' })
      .expect(201);

    const accept = () =>
      request(app)
        .post('/invitations/accept')
        .set(bob.auth)
        .send({ token: tokenFrom(outbox, bob.email) });

    audit.failing = true;
    await accept().expect(500);
    await request(app).get(`/orgs/${acme}`).set(bob.auth).expect(404);
    audit.failing = false;
    await accept().expect(200, { orgId: acme, role: 'member' });
  });
});
