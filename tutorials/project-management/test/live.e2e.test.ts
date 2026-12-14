import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TestingModule } from 'bunavel/testing';
import { ProjectEvents } from '../src/events/project-events.service';
import { openStream } from './support/sse';
import { PG_URL, as, bootApp, createProject, signUp, type TestUser } from './support/app';

describe.skipIf(!PG_URL)('live updates over Server-Sent Events (TEST_PG_URL)', () => {
  let app: TestingModule;
  let close: () => Promise<void>;
  let base: URL;
  let owner: TestUser;
  let outsider: TestUser;
  let projectId: number;

  async function subscribers(count: number) {
    const events = app.get(ProjectEvents);

    while (events.subscriberCount(projectId) !== count) await Bun.sleep(1);
  }

  beforeAll(async () => {
    ({ app, close } = await bootApp());
    base = (await app.listen({ port: 0, hostname: '127.0.0.1' })).url;
    owner = await signUp(app, 'olive');
    outsider = await signUp(app, 'otto');
    projectId = await createProject(app, owner);
  });

  afterAll(() => close?.());

  test('members receive task and comment events as they happen', async () => {
    const stream = await openStream(new URL(`/projects/${projectId}/events`, base), owner.token);

    expect(stream.res.headers.get('content-type')).toBe('text/event-stream');
    await subscribers(1);

    const task = await as(app, owner)
      .post(`/projects/${projectId}/tasks`)
      .send({ title: 'Live task' })
      .json<{ id: number }>();

    expect((await stream.next('task.created')).data).toMatchObject({
      id: task.id,
      title: 'Live task',
    });

    await as(app, owner).patch(`/tasks/${task.id}`).send({ status: 'doing' }).expect(200);
    expect((await stream.next('task.updated')).data).toMatchObject({ status: 'doing' });

    await as(app, owner).post(`/tasks/${task.id}/comments`).send({ body: 'On it' }).expect(201);
    expect((await stream.next('comment.added')).data).toMatchObject({
      taskId: task.id,
      body: 'On it',
    });

    await as(app, owner).delete(`/tasks/${task.id}`).expect(204);
    expect((await stream.next('task.deleted')).data).toEqual({ id: task.id });

    // Event ids increase, so a client can tell what it has seen.
    const ids = stream.events.map((e) => Number(e.id));

    expect(ids).toEqual([...ids].sort((a, b) => a - b));

    // Disconnecting removes the subscriber on the server.
    stream.close();
    await subscribers(0);
  });

  test('signing out ends the streams the session opened', async () => {
    const session = await signUp(app, 'sam');

    await as(app, owner)
      .post(`/projects/${projectId}/invitations`)
      .send({ email: session.user.email })
      .expect(202);

    const [invitation] = await as(app, session).get('/invitations').json<Array<{ id: number }>>();

    await as(app, session).post(`/invitations/${invitation!.id}/accept`).expect(200);

    const stream = await openStream(new URL(`/projects/${projectId}/events`, base), session.token);

    await subscribers(1);
    await as(app, session).post('/auth/signout').expect(204);
    // The server ended the stream and dropped its subscription.
    await subscribers(0);
    expect(await stream.ended).toBe(true);
  });

  test('outsiders get a 404 before any stream starts, anonymous users a 401', async () => {
    const url = new URL(`/projects/${projectId}/events`, base);
    const refused = await openStream(url, outsider.token);

    expect(refused.res.status).toBe(404);
    expect((await fetch(url)).status).toBe(401);
    expect(app.get(ProjectEvents).subscriberCount(projectId)).toBe(0);
  });
});
