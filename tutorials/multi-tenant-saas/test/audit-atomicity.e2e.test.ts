import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { testTransport } from 'bunavel/mail';
import { request, type TestingModule } from 'bunavel/testing';
import { AuditService } from '../src/audit/audit.service';
import type { AuditEntry } from '../src/audit/interfaces/audit-event.interface';
import { memberships, organizations, projects } from '../src/database/schema';
import {
  PG_URL,
  bootApp,
  closeApp,
  createOrg,
  dbOf,
  signUp,
  tokenFrom,
  type Session,
} from './support/app';

/**
 * The real audit log, which can be told to fail its next writes: by throwing before it writes,
 * or by writing a row Postgres refuses (an actor that doesn't exist breaks the foreign key).
 */
class FailingAuditService extends AuditService {
  failing = false;
  refused = false;

  override async record(entry: AuditEntry): Promise<void> {
    if (this.failing) throw new Error('the audit log is down');

    await super.record(this.refused ? { ...entry, actorId: crypto.randomUUID() } : entry);
  }
}

/*
 * Committed tests, not inRollback(): each checks that a service's own transaction rolls back
 * when its audit entry fails. Inside a test transaction the service would join it instead, and
 * nothing would roll back until the test ends. closeApp() deletes what they committed.
 */
describe.skipIf(!PG_URL)('a change commits only with its audit entry (TEST_PG_URL)', () => {
  const outbox = testTransport();
  let app: TestingModule;
  let audit: FailingAuditService;
  let ada: Session;
  let acme: string;

  const tables = { organizations, projects, memberships };
  const count = (table: keyof typeof tables) => dbOf(app).$count(tables[table]);

  beforeAll(async () => {
    process.env.AUTH_RATE_LIMIT = '1000';
    app = await bootApp(outbox, (builder) =>
      builder.overrideProvider(AuditService).useClass(FailingAuditService),
    );
    audit = app.get(AuditService) as FailingAuditService;
    ada = await signUp(app, 'Ada');
    acme = await createOrg(app, ada, 'Acme');
  });

  afterEach(() => {
    audit.failing = false;
    audit.refused = false;
  });

  afterAll(() => closeApp(app));

  test('creating an organization rolls back when its audit entry fails', async () => {
    const [orgs, members] = [await count('organizations'), await count('memberships')];

    audit.failing = true;
    await request(app).post('/orgs').set(ada.auth).send({ name: 'Ghost' }).expect(500);
    expect(await count('organizations')).toBe(orgs);
    expect(await count('memberships')).toBe(members);
  });

  test('an audit row the database refuses rolls the change back too, and answers 422', async () => {
    const orgs = await count('organizations');

    audit.refused = true;
    // The foreign key violation comes from a Drizzle query; bunavel's SQL error mapping answers
    // 422, as for any reference to a row that doesn't exist.
    await request(app).post('/orgs').set(ada.auth).send({ name: 'Ghost' }).expect(422, {
      statusCode: 422,
      message: 'Related record not found',
    });
    expect(await count('organizations')).toBe(orgs);
  });

  test('creating and updating a project roll back too', async () => {
    const path = `/orgs/${acme}/projects`;

    audit.failing = true;
    await request(app).post(path).set(ada.auth).send({ name: 'Ghost' }).expect(500);
    expect(await count('projects')).toBe(0);

    audit.failing = false;

    const { id } = await request(app)
      .post(path)
      .set(ada.auth)
      .send({ name: 'Real' })
      .expect(201)
      .json<{ id: string }>();

    audit.failing = true;
    await request(app).patch(`${path}/${id}`).set(ada.auth).send({ name: 'Renamed' }).expect(500);
    audit.failing = false;
    expect(
      await request(app).get(`${path}/${id}`).set(ada.auth).json<{ name: string }>(),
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
