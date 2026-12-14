import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SchedulerRegistry } from 'bunavel/schedule';
import type { TestingModule } from 'bunavel/testing';
import { ProjectEvents } from '../src/events/project-events.service';
import { RemindersService } from '../src/reminders/reminders.service';
import { PG_URL, as, bootApp, createProject, signUp, type TestUser } from './support';

type Read = { readAt: string | null };

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

/** RemindersService as each instance builds it, kept in order so the test can call its job. */
class ReachableRemindersService extends RemindersService {
  static readonly instances: ReachableRemindersService[] = [];

  constructor() {
    super();
    ReachableRemindersService.instances.push(this);
  }
}

describe.skipIf(!PG_URL)('due-date reminders (TEST_PG_URL)', () => {
  let app: TestingModule;
  let apps: TestingModule[];
  let close: () => Promise<void>;
  let owner: TestUser;
  let projectId: number;
  let schedule: { expression: unknown; active: boolean };

  async function task(title: string, dueAt: string | null, extra: object = {}) {
    return as(app, owner)
      .post(`/projects/${projectId}/tasks`)
      .send({ title, dueAt, assigneeId: owner.user.id, ...extra })
      .expect(201)
      .json<{ id: number }>();
  }

  beforeAll(async () => {
    // Two instances on one database, as a deployment would run them: both run the job.
    ({ app, apps, close } = await bootApp('reminders', {}, 2, (builder) =>
      builder.overrideProvider(RemindersService).useClass(ReachableRemindersService),
    ));

    const job = app.get(SchedulerRegistry).get('task-reminders');

    schedule = { expression: job.schedule, active: job.active };

    // The tests call the job themselves: stop the timers, so a minute boundary can't race them.
    for (const instance of apps) instance.get(SchedulerRegistry).get('task-reminders').stop();

    owner = await signUp(app, 'olive');
    projectId = await createProject(app, owner);
  });

  afterAll(() => close?.());

  test('the job was scheduled to run every minute', () => {
    expect(schedule).toEqual({ expression: '* * * * *', active: true });
  });

  test('reminds once for open tasks due within the lead time', async () => {
    const soon = await task('Due soon', inMinutes(30));
    const overdue = await task('Overdue', inMinutes(-10));

    await task('Later', inMinutes(180));
    await task('No date', null);

    await task('Unassigned', inMinutes(5), { assigneeId: null });

    const finished = await task('Finished', inMinutes(5));

    await as(app, owner).patch(`/tasks/${finished.id}`).send({ status: 'done' }).expect(200);

    const published: unknown[] = [];
    const events = app.get(ProjectEvents);
    const original = events.publish.bind(events);

    events.publish = (id, type, data) => {
      if (type === 'task.reminder') published.push(data);

      return original(id, type, data);
    };

    try {
      // Both instances run the job at the same moment; each task is claimed by one of them.
      const [a, b] = await Promise.all(
        ReachableRemindersService.instances.map((reminders) => reminders.sendDueReminders()),
      );
      const claimed = [...a!, ...b!].map((t) => t.id);

      expect(claimed.sort()).toEqual([soon.id, overdue.id].sort());
      expect(new Set(claimed).size).toBe(claimed.length);
      // Claimed: running again finds nothing new.
      expect(await ReachableRemindersService.instances[0]!.sendDueReminders()).toEqual([]);
      expect(published.length).toBeLessThanOrEqual(2);
    } finally {
      events.publish = original;
    }

    const notifications = await as(app, owner)
      .get('/notifications')
      .expect(200)
      .json<Array<{ id: number; taskId: number; message: string; readAt: string | null }>>();

    expect(notifications.map((n) => n.taskId).sort()).toEqual([soon.id, overdue.id].sort());
    expect(notifications.find((n) => n.taskId === soon.id)?.message).toStartWith(
      '"Due soon" is due at ',
    );

    await as(app, owner).post(`/notifications/${notifications[0]!.id}/read`).expect(204);

    const after = await as(app, owner).get('/notifications').json<Read[]>();

    // Unread first: the one just read moved to the end.
    expect(after.at(-1)?.readAt).toBeString();
  });

  test('a new due date or a new assignee makes the task due a reminder again', async () => {
    const reminders = ReachableRemindersService.instances[0]!;
    const moved = await task('Moved', inMinutes(15));

    expect((await reminders.sendDueReminders()).map((t) => t.id)).toEqual([moved.id]);

    await as(app, owner)
      .patch(`/tasks/${moved.id}`)
      .send({ dueAt: inMinutes(20) })
      .expect(200);
    expect((await reminders.sendDueReminders()).map((t) => t.id)).toEqual([moved.id]);

    // The unassigned task from the test above was never claimed; assigning it arms it.
    const [unassigned] = await as(app, owner)
      .get(`/projects/${projectId}/tasks?status=todo`)
      .json<Array<{ id: number; title: string }>>()
      .then((tasks) => tasks.filter((t) => t.title === 'Unassigned'));

    await as(app, owner)
      .patch(`/tasks/${unassigned!.id}`)
      .send({ assigneeId: owner.user.id })
      .expect(200);
    expect((await reminders.sendDueReminders()).map((t) => t.id)).toEqual([unassigned!.id]);
  });

  test("someone else's notification reads as missing", async () => {
    const other = await signUp(app, 'otto');
    const [mine] = await as(app, owner).get('/notifications').json<Array<{ id: number }>>();

    await as(app, other).post(`/notifications/${mine!.id}/read`).expect(404);
  });
});
