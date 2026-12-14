import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request, type TestingModule } from 'bunavel/testing';
import {
  PG_URL,
  inRollback,
  as,
  bootApp,
  createProject,
  signUp,
  type TestUser,
} from './support/app';

describe.skipIf(!PG_URL)('accounts, projects and invitations (TEST_PG_URL)', () => {
  let app: TestingModule;
  let close: () => Promise<void>;
  let owner: TestUser;
  let member: TestUser;
  let outsider: TestUser;

  beforeAll(async () => {
    ({ app, close } = await bootApp());
    owner = await signUp(app, 'olive');
    member = await signUp(app, 'mo');
    outsider = await signUp(app, 'otto');
  });

  afterAll(() => close?.());

  test('accounts: a taken email is a 409, a wrong password a 401, sign-out revokes', () =>
    inRollback(app, async () => {
      await request(app)
        .post('/auth/signup')
        .send({ email: 'OLIVE@example.com', name: 'x', password: '12345678' })
        .expect(409);
      await request(app)
        .post('/auth/signin')
        .send({ email: 'olive@example.com', password: 'wrong password' })
        .expect(401, { statusCode: 401, message: 'Wrong email or password' });

      const session = await request(app)
        .post('/auth/signin')
        .send({ email: 'olive@example.com', password: 'correct horse battery' })
        .expect(200)
        .json<TestUser>();

      await as(app, session).post('/auth/signout').expect(204);
      await as(app, session).get('/projects').expect(401);
    }));

  test('every project route needs a signed-in user', () =>
    inRollback(app, async () => {
      await request(app).get('/projects').expect(401);
      await request(app).post('/projects').send({ name: 'x' }).expect(401);
    }));

  test('the creator owns a new project and sees it in their list', () =>
    inRollback(app, async () => {
      const id = await createProject(app, owner, 'Website');
      const list = await as(app, owner).get('/projects').expect(200).json<unknown[]>();

      expect(list).toContainEqual({
        id,
        name: 'Website',
        role: 'owner',
        createdAt: expect.any(String),
      });
      expect(await as(app, owner).get(`/projects/${id}`).expect(200).json()).toMatchObject({
        id,
        role: 'owner',
        members: [{ id: owner.user.id, name: 'olive', role: 'owner' }],
      });
    }));

  test('outsiders get a 404, the same as for a project that does not exist', () =>
    inRollback(app, async () => {
      const id = await createProject(app, owner);

      await as(app, outsider).get(`/projects/${id}`).expect(404);
      await as(app, outsider).get('/projects/999999').expect(404);
      // Ids are bounded: one too large for the column is a 400, not a database error.
      await as(app, outsider).get('/projects/99999999999').expect(400);
    }));

  test('members join by accepting an invitation; inviting reveals nothing', () =>
    inRollback(app, async () => {
      const id = await createProject(app, owner, 'Invites');
      const invite = (email: string) =>
        as(app, owner).post(`/projects/${id}/invitations`).send({ email });

      // The same answer for an account and for an address nobody signed up with.
      await invite('MO@example.com').expect(202, { email: 'mo@example.com' });
      await invite('nobody@example.com').expect(202, { email: 'nobody@example.com' });
      await as(app, member)
        .post(`/projects/${id}/invitations`)
        .send({ email: 'otto@example.com' })
        .expect(404); // not a member yet

      const [invitation] = await as(app, member)
        .get('/invitations')
        .expect(200)
        .json<Array<{ id: number; projectName: string; invitedBy: string }>>();

      expect(invitation).toMatchObject({
        projectId: id,
        projectName: 'Invites',
        invitedBy: 'olive',
      });
      await as(app, outsider).post(`/invitations/${invitation!.id}/accept`).expect(404);
      await as(app, member).post(`/invitations/${invitation!.id}/accept`).expect(200);
      await as(app, member).post(`/invitations/${invitation!.id}/accept`).expect(404);

      expect(await as(app, member).get(`/projects/${id}`).expect(200).json()).toMatchObject({
        role: 'member',
        members: [
          { id: owner.user.id, role: 'owner' },
          { id: member.user.id, role: 'member' },
        ],
      });
      // Members can't invite: that's the owner's call.
      await as(app, member)
        .post(`/projects/${id}/invitations`)
        .send({ email: 'otto@example.com' })
        .expect(403, { statusCode: 403, message: 'Only the owner can invite members' });
    }));
});

describe.skipIf(!PG_URL)('rate limits (TEST_PG_URL)', () => {
  let app: TestingModule;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ app, close } = await bootApp({ AUTH_RATE_LIMIT: '3' }));
  });

  afterAll(() => close?.());

  test('sign-in attempts past the limit get a 429 with Retry-After', () =>
    inRollback(app, async () => {
      const attempt = () =>
        request(app).post('/auth/signin').send({ email: 'x@example.com', password: 'guess' });

      for (let i = 0; i < 3; i++) await attempt().expect(401);

      const res = await attempt().expect(429);

      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    }));
});
