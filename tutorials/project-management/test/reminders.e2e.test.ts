import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SchedulerRegistry } from 'bunavel/schedule';
import type { TestingModule } from 'bunavel/testing';
import { eq, like } from 'drizzle-orm';
import { ProjectEvents } from '../src/events/project-events.service';
import { CLAIM_BATCH, RemindersService } from '../src/reminders/reminders.service';
import type { Db } from '../src/database/db';
import { notifications, tasks } from '../src/database/schema';
import { PG_URL, as, bootApp, createProject, signUp, type TestUser } from './support/app';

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
  let db: Db;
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
    ({ app, apps, db, close } = await bootApp({}, 2, (builder) =>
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

    const inbox = await as(app, owner)
      .get('/notifications')
      .expect(200)
      .json<Array<{ id: number; taskId: number; message: string; readAt: string | null }>>();

    expect(inbox.map((n) => n.taskId).sort()).toEqual([soon.id, overdue.id].sort());
    expect(inbox.find((n) => n.taskId === soon.id)?.message).toStartWith('"Due soon" is due at ');

    await as(app, owner).post(`/notifications/${inbox[0]!.id}/read`).expect(204);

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
      .then((list) => list.filter((t) => t.title === 'Unassigned'));

    await as(app, owner)
      .patch(`/tasks/${unassigned!.id}`)
      .send({ assigneeId: owner.user.id })
      .expect(200);
    expect((await reminders.sendDueReminders()).map((t) => t.id)).toEqual([unassigned!.id]);
  });

  test('a task another instance has locked is skipped, not waited for', async () => {
    const reminders = ReachableRemindersService.instances[0]!;
    const held = await task('Held', inMinutes(10));
    const free = await task('Free', inMinutes(10));
    let release!: () => void;
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));

    // Another instance in the middle of its claim: it holds the row lock on "Held".
    const holder = db.transaction(async (tx) => {
      await tx.select().from(tasks).where(eq(tasks.id, held.id)).for('update');
      locked();
      await new Promise<void>((resolve) => (release = resolve));
    });

    await isLocked;

    const first = await Promise.race([
      reminders.sendDueReminders().then((due) => due.map((t) => t.id)),
      Bun.sleep(2000).then(() => 'waited for the lock'),
    ]);

    release();
    await holder;
    expect(first).toEqual([free.id]);
    // Once released, the next run claims it.
    expect((await reminders.sendDueReminders()).map((t) => t.id)).toEqual([held.id]);
  });

  test("someone else's notification reads as missing", async () => {
    const other = await signUp(app, 'otto');
    const [mine] = await as(app, owner).get('/notifications').json<Array<{ id: number }>>();

    await as(app, other).post(`/notifications/${mine!.id}/read`).expect(404);
  });

  test('a backlog larger than one batch is claimed in batches, all of it', async () => {
    const backlog = CLAIM_BATCH + 7;

    // Straight into the table: a backlog left while the job wasn't running.
    await db.insert(tasks).values(
      Array.from({ length: backlog }, (_, i) => ({
        projectId,
        title: `Backlog ${i}`,
        assigneeId: owner.user.id,
        dueAt: new Date(Date.now() - 60_000),
      })),
    );

    const due = await ReachableRemindersService.instances[0]!.sendDueReminders();
    const stored = await db.$count(notifications, like(notifications.message, '"Backlog %'));

    expect(due).toHaveLength(backlog);
    expect(stored).toBe(backlog);
  });
});
