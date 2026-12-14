import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TestingModule } from 'bunavel/testing';
import { ProjectsService } from '../src/projects/projects.service';
import {
  PG_URL,
  inRollback,
  addMember,
  as,
  bootApp,
  createProject,
  signUp,
  type TestUser,
} from './support/app';

type Task = { id: number; title: string; status: string; assigneeId: number | null };

describe.skipIf(!PG_URL)('tasks and comments (TEST_PG_URL)', () => {
  let app: TestingModule;
  let close: () => Promise<void>;
  let owner: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let projectId: number;

  beforeAll(async () => {
    ({ app, close } = await bootApp());
    owner = await signUp(app, 'olive');
    member = await signUp(app, 'mo');
    outsider = await signUp(app, 'otto');
    projectId = await createProject(app, owner);
    await addMember(app, projectId, owner, member);
  });

  afterAll(() => close?.());

  test('members create, filter, update and delete tasks', () =>
    inRollback(app, async () => {
      const task = await as(app, owner)
        .post(`/projects/${projectId}/tasks`)
        .send({ title: 'Write copy', assigneeId: member.user.id, dueAt: '2026-12-20T09:00:00Z' })
        .expect(201)
        .json<Task>();

      expect(task).toMatchObject({
        title: 'Write copy',
        description: '',
        status: 'todo',
        assigneeId: member.user.id,
        dueAt: '2026-12-20T09:00:00.000Z',
      });

      await as(app, member)
        .post(`/projects/${projectId}/tasks`)
        .send({ title: 'Unassigned' })
        .expect(201);

      const mine = await as(app, member)
        .get(`/projects/${projectId}/tasks?assigneeId=${member.user.id}`)
        .expect(200)
        .json<Task[]>();

      expect(mine.map((t) => t.title)).toEqual(['Write copy']);

      const done = await as(app, member)
        .patch(`/tasks/${task.id}`)
        .send({ status: 'done' })
        .expect(200)
        .json<Task>();

      expect(done.status).toBe('done');
      expect(
        (await as(app, owner).get(`/projects/${projectId}/tasks?status=done`).json<Task[]>()).map(
          (t) => t.id,
        ),
      ).toEqual([task.id]);

      await as(app, owner).delete(`/tasks/${task.id}`).expect(204);
      await as(app, owner).get(`/tasks/${task.id}`).expect(404);
    }));

  test('input is validated: empty titles, bad dates, empty patches', () =>
    inRollback(app, async () => {
      const tasks = `/projects/${projectId}/tasks`;

      await as(app, owner).post(tasks).send({ title: '  ' }).expect(400);
      await as(app, owner).post(tasks).send({ title: 'x', dueAt: 'tomorrow' }).expect(400);

      const task = await as(app, owner).post(tasks).send({ title: 'x' }).json<Task>();

      await as(app, owner).patch(`/tasks/${task.id}`).send({}).expect(400);
      await as(app, owner).patch(`/tasks/${task.id}`).send({ status: 'blocked' }).expect(400);
    }));

  test('only members of the project can be assigned', () =>
    inRollback(app, async () => {
      const refused = { statusCode: 422, message: 'The assignee must be a member of the project' };

      await as(app, owner)
        .post(`/projects/${projectId}/tasks`)
        .send({ title: 'x', assigneeId: outsider.user.id })
        .expect(422, refused);

      const task = await as(app, owner)
        .post(`/projects/${projectId}/tasks`)
        .send({ title: 'x' })
        .json<Task>();

      await as(app, owner)
        .patch(`/tasks/${task.id}`)
        .send({ assigneeId: outsider.user.id })
        .expect(422, refused);
    }));

  test('lists page by id with `after` and `limit`', () =>
    inRollback(app, async () => {
      const project = await createProject(app, owner, 'Paging');

      for (const title of ['a', 'b', 'c']) {
        await as(app, owner).post(`/projects/${project}/tasks`).send({ title }).expect(201);
      }

      const first = await as(app, owner).get(`/projects/${project}/tasks?limit=2`).json<Task[]>();
      const rest = await as(app, owner)
        .get(`/projects/${project}/tasks?limit=2&after=${first[1]!.id}`)
        .json<Task[]>();

      expect(first.map((t) => t.title)).toEqual(['a', 'b']);
      expect(rest.map((t) => t.title)).toEqual(['c']);
    }));

  test('outsiders cannot read, change or comment on tasks', () =>
    inRollback(app, async () => {
      const task = await as(app, owner)
        .post(`/projects/${projectId}/tasks`)
        .send({ title: 'Private' })
        .json<Task>();

      await as(app, outsider).get(`/projects/${projectId}/tasks`).expect(404);
      await as(app, outsider).post(`/projects/${projectId}/tasks`).send({ title: 'x' }).expect(404);
      await as(app, outsider).get(`/tasks/${task.id}`).expect(404);
      await as(app, outsider).patch(`/tasks/${task.id}`).send({ title: 'mine now' }).expect(404);
      await as(app, outsider).delete(`/tasks/${task.id}`).expect(404);
      await as(app, outsider).post(`/tasks/${task.id}/comments`).send({ body: 'hi' }).expect(404);
      await as(app, outsider).get(`/tasks/${task.id}/comments`).expect(404);
      await as(app, owner)
        .get(`/tasks/${task.id}`)
        .expect(200, { ...task });
    }));

  test('comments are listed oldest first with their authors', () =>
    inRollback(app, async () => {
      const task = await as(app, owner)
        .post(`/projects/${projectId}/tasks`)
        .send({ title: 'Discuss' })
        .json<Task>();

      await as(app, owner)
        .post(`/tasks/${task.id}/comments`)
        .send({ body: 'Thoughts?' })
        .expect(201);
      await as(app, member)
        .post(`/tasks/${task.id}/comments`)
        .send({ body: '  Ship it  ' })
        .expect(201);

      const comments = await as(app, member).get(`/tasks/${task.id}/comments`).expect(200).json();

      expect(comments).toEqual([
        expect.objectContaining({
          body: 'Thoughts?',
          author: { id: owner.user.id, name: 'olive' },
        }),
        expect.objectContaining({ body: 'Ship it', author: { id: member.user.id, name: 'mo' } }),
      ]);
    }));
});

/** A membership check with a bug: everyone counts as a member of every project. */
class EveryoneIsAMember extends ProjectsService {
  override async isMember(): Promise<boolean> {
    return true;
  }
}

describe.skipIf(!PG_URL)('the foreign keys behind the service (TEST_PG_URL)', () => {
  let app: TestingModule;
  let close: () => Promise<void>;
  let owner: TestUser;
  let projectId: number;

  beforeAll(async () => {
    ({ app, close } = await bootApp({}, 1, (builder) =>
      builder.overrideProvider(ProjectsService).useClass(EveryoneIsAMember),
    ));
    owner = await signUp(app, 'olive');
    projectId = await createProject(app, owner);
  });

  afterAll(() => close?.());

  test('an assignee that gets past the service is refused by Postgres with a 422', () =>
    inRollback(app, async () => {
      // No such user: the service lets it through, tasks_assignee_id's foreign key doesn't, and
      // bunavel's SQL error mapping answers 422 instead of 500.
      await as(app, owner)
        .post(`/projects/${projectId}/tasks`)
        .send({ title: 'Ghost work', assigneeId: 999_999 })
        .expect(422, { statusCode: 422, message: 'Related record not found' });
    }));
});
