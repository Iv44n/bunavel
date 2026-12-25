import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SchedulerRegistry } from 'bunavel/schedule';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import type { Reminder } from '../src/jobs/interfaces/reminder.interface';
import type { Stats } from '../src/stats/interfaces/stats.interface';

type JobView = {
  name: string;
  kind: string;
  active: boolean;
  runs: number;
  nextRun: string | null;
};

describe('scheduling (e2e)', () => {
  let app: TestingModule;

  beforeAll(async () => {
    app = await Test.createTestingModule({ imports: [AppModule] }).compile();
    // Jobs start on init, in onApplicationBootstrap.
    await app.init();
  });

  afterAll(() => app?.close());

  test('every decorated job is registered under its name and started', async () => {
    const jobs = await request(app).get('/jobs').expect(200).json<JobView[]>();

    expect(jobs.map(({ name, kind }) => ({ name, kind }))).toEqual([
      { name: 'sessions.purge', kind: 'cron' },
      { name: 'stats.warm', kind: 'timeout' },
      { name: 'stats.refresh', kind: 'interval' },
    ]);
    expect(jobs.every((j) => j.active)).toBe(true);
  });

  test('the cron job ran once at boot (runOnInit) and next fires on a five-minute mark', async () => {
    const purge = app.get(SchedulerRegistry).get('sessions.purge');

    expect(purge.runs).toBe(1);
    const next = purge.nextRun()!;

    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(next.getUTCMinutes() % 5).toBe(0);
    expect(next.getUTCSeconds()).toBe(0);
  });

  test('a job can be run on demand: the purge removes expired sessions', async () => {
    await request(app).post('/sessions').send({ user: 'ada', ttlSeconds: 0 }).expect(201);
    await request(app).post('/sessions').send({ user: 'bob', ttlSeconds: 60 }).expect(201);

    const purge = await request(app).post('/jobs/sessions.purge/run').expect(200).json<JobView>();

    expect(purge.runs).toBe(2);
    const sessions = await request(app).get('/sessions').expect(200).json<{ user: string }[]>();

    expect(sessions.map((s) => s.user)).toEqual(['bob']);
  });

  test('the timeout fires once, half a second after boot, and the interval can be stopped', async () => {
    const warm = app.get(SchedulerRegistry).get('stats.warm');

    await Bun.sleep(600);
    expect(warm.runs).toBe(1);
    expect(warm.active).toBe(false);
    expect(await request(app).get('/stats').expect(200).json<Stats>()).toMatchObject({
      activeSessions: 1,
      users: 1,
      refreshes: 1,
    });

    const stopped = await request(app).post('/jobs/stats.refresh/stop').expect(200).json<JobView>();

    expect(stopped).toMatchObject({ active: false, nextRun: null });
    const started = await request(app)
      .post('/jobs/stats.refresh/start')
      .expect(200)
      .json<JobView>();

    expect(started.active).toBe(true);
    expect(Date.parse(started.nextRun!)).toBeGreaterThan(Date.now());
  });

  test('a reminder is a timeout added at runtime, removed once it fires', async () => {
    const reminder = await request(app)
      .post('/reminders')
      .send({ message: 'feed the cat', delayMs: 30 })
      .expect(201)
      .json<Reminder>();

    expect(app.get(SchedulerRegistry).has(`reminder-${reminder.id}`)).toBe(true);
    await Bun.sleep(80);
    const [fired] = await request(app).get('/reminders').expect(200).json<Reminder[]>();

    expect(fired!.firedAt).not.toBeNull();
    expect(app.get(SchedulerRegistry).has(`reminder-${reminder.id}`)).toBe(false);
  });

  test('a reminder run by hand fires once: its timer is stopped', async () => {
    const reminder = await request(app)
      .post('/reminders')
      .send({ message: 'water the plants', delayMs: 250 })
      .expect(201)
      .json<Reminder>();

    await request(app).post(`/jobs/reminder-${reminder.id}/run`).expect(200);
    expect(app.get(SchedulerRegistry).has(`reminder-${reminder.id}`)).toBe(false);
    const firedAt = (await request(app).get('/reminders').expect(200).json<Reminder[]>()).find(
      (r) => r.id === reminder.id,
    )!.firedAt;

    await Bun.sleep(300);
    const later = await request(app).get('/reminders').expect(200).json<Reminder[]>();

    expect(firedAt).not.toBeNull();
    expect(later.find((r) => r.id === reminder.id)!.firedAt).toBe(firedAt);
  });

  test('an unknown job is a 404', async () => {
    await request(app).post('/jobs/nope/run').expect(404);
  });
});
