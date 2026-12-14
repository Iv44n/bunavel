import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { testTransport } from 'bunavel/mail';
import { request, type TestingModule } from 'bunavel/testing';
import {
  PG_URL,
  addMember,
  bootApp,
  createDatabase,
  createOrg,
  dropDatabase,
  restoreEnv,
  signUp,
  type Session,
} from './support';

type Project = { id: string; name: string; description: string };

describe.skipIf(!PG_URL)('tenant-owned projects (TEST_PG_URL)', () => {
  const outbox = testTransport();
  let app: TestingModule;
  let dbName: string;
  let ada: Session; // owner of Acme
  let bob: Session; // owner of Globex
  let mia: Session; // member of Acme
  let acme: string;
  let globex: string;
  let acmeProject: Project;

  beforeAll(async () => {
    const db = await createDatabase('projects');

    dbName = db.name;
    process.env.AUTH_RATE_LIMIT = '1000';
    app = await bootApp(db.url, outbox);
    [ada, bob, mia] = [
      await signUp(app, 'Ada'),
      await signUp(app, 'Bob'),
      await signUp(app, 'Mia'),
    ];
    acme = await createOrg(app, ada, 'Acme');
    globex = await createOrg(app, bob, 'Globex');
    await addMember(app, outbox, acme, ada, mia, 'member');
    acmeProject = await request(app)
      .post(`/orgs/${acme}/projects`)
      .set(ada.auth)
      .send({ name: 'Website', description: 'The marketing site' })
      .expect(201)
      .json<Project>();
  });

  afterAll(async () => {
    await app?.close();
    await dropDatabase(dbName);
    restoreEnv();
  });

  test('every route needs a signed-in user', async () => {
    await request(app).get(`/orgs/${acme}/projects`).expect(401);
    await request(app)
      .get(`/orgs/${acme}/projects`)
      .set('authorization', 'Bearer not-a-real-token-at-all')
      .expect(401);
  });

  test('members list, read and update their organization’s projects', async () => {
    const list = await request(app).get(`/orgs/${acme}/projects`).set(mia.auth).json<Project[]>();

    expect(list).toEqual([expect.objectContaining({ name: 'Website' })]);
    await request(app).get(`/orgs/${acme}/projects/${acmeProject.id}`).set(mia.auth).expect(200);

    const updated = await request(app)
      .patch(`/orgs/${acme}/projects/${acmeProject.id}`)
      .set(mia.auth)
      .send({ description: 'New copy' })
      .expect(200)
      .json<Project>();

    expect(updated).toMatchObject({ name: 'Website', description: 'New copy' });
  });

  test('a partial update changes only the fields it sends; an empty one is refused', async () => {
    const project = await request(app)
      .post(`/orgs/${acme}/projects`)
      .set(ada.auth)
      .send({ name: 'Docs', description: 'Keep me' })
      .expect(201)
      .json<Project>();
    const path = `/orgs/${acme}/projects/${project.id}`;
    const renamed = await request(app)
      .patch(path)
      .set(ada.auth)
      .send({ name: 'Handbook' })
      .expect(200)
      .json<Project>();

    expect(renamed).toMatchObject({ name: 'Handbook', description: 'Keep me' });
    await request(app).patch(path).set(ada.auth).send({}).expect(400);
    await request(app).delete(path).set(ada.auth).expect(204);
  });

  test('another organization sees none of it: list, get, update and delete', async () => {
    // Bob isn't a member of Acme: the organization itself is a 404.
    await request(app).get(`/orgs/${acme}/projects`).set(bob.auth).expect(404);
    await request(app).get(`/orgs/${acme}/projects/${acmeProject.id}`).set(bob.auth).expect(404);

    // Through his own organization, Acme's project id matches nothing either.
    const path = `/orgs/${globex}/projects/${acmeProject.id}`;

    expect(
      await request(app).get(`/orgs/${globex}/projects`).set(bob.auth).expect(200).json(),
    ).toEqual([]);
    await request(app).get(path).set(bob.auth).expect(404);
    await request(app).patch(path).set(bob.auth).send({ name: 'Mine' }).expect(404);
    await request(app).delete(path).set(bob.auth).expect(404);

    // Acme's project is untouched.
    const project = await request(app)
      .get(`/orgs/${acme}/projects/${acmeProject.id}`)
      .set(ada.auth)
      .expect(200)
      .json<Project>();

    expect(project.name).toBe('Website');
  });

  test('a member can’t delete a project or read the audit log; an admin can', async () => {
    await request(app).delete(`/orgs/${acme}/projects/${acmeProject.id}`).set(mia.auth).expect(403);
    await request(app).get(`/orgs/${acme}/audit`).set(mia.auth).expect(403);

    const temp = await request(app)
      .post(`/orgs/${acme}/projects`)
      .set(mia.auth)
      .send({ name: 'Temp' })
      .expect(201)
      .json<Project>();

    await request(app).delete(`/orgs/${acme}/projects/${temp.id}`).set(ada.auth).expect(204);
    await request(app).get(`/orgs/${acme}/projects/${temp.id}`).set(ada.auth).expect(404);
  });

  test('every change is in the audit log, scoped to its organization', async () => {
    type Event = { action: string; actorId: string; target: string };
    const events = await request(app)
      .get(`/orgs/${acme}/audit`)
      .set(ada.auth)
      .expect(200)
      .json<Event[]>();

    expect(events.map((e) => e.action)).toEqual([
      'project.deleted',
      'project.created',
      'project.deleted',
      'project.updated',
      'project.created',
      'project.updated',
      'project.created',
      'member.joined',
      'member.invited',
      'org.created',
    ]);
    expect(events[5]).toMatchObject({ actorId: mia.id, target: `project:${acmeProject.id}` });

    const globexEvents = await request(app)
      .get(`/orgs/${globex}/audit`)
      .set(bob.auth)
      .json<Event[]>();

    expect(globexEvents.map((e) => e.action)).toEqual(['org.created']);
  });

  test('the audit log pages with ?before', async () => {
    type Event = { id: string };
    const [first, second] = await request(app)
      .get(`/orgs/${acme}/audit?limit=2`)
      .set(ada.auth)
      .json<Event[]>();
    const next = await request(app)
      .get(`/orgs/${acme}/audit?limit=1&before=${second!.id}`)
      .set(ada.auth)
      .json<Event[]>();

    expect(Number(next[0]!.id)).toBeLessThan(Number(second!.id));
    expect(Number(second!.id)).toBeLessThan(Number(first!.id));
  });

  test('a malformed organization id is a 404, not a database error', async () => {
    await request(app).get('/orgs/not-a-uuid/projects').set(ada.auth).expect(404);
  });
});
