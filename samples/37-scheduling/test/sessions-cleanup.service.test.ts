import { describe, expect, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { SessionsCleanupService } from '../src/sessions/sessions-cleanup.service';
import { SessionsService } from '../src/sessions/sessions.service';

// Without ScheduleModule nothing is scheduled: the job is a plain method, called directly.
describe('SessionsCleanupService (unit)', () => {
  test('purgeExpired() removes only the expired sessions', async () => {
    await using app = await Test.createTestingModule({
      providers: [SessionsService, SessionsCleanupService],
    }).compile();
    const sessions = app.get(SessionsService);
    const cleanup = app.get(SessionsCleanupService);

    sessions.create({ user: 'ada', ttlSeconds: 0 });
    sessions.create({ user: 'bob', ttlSeconds: 60 });
    cleanup.purgeExpired();

    expect(cleanup.lastPurged).toBe(1);
    expect(sessions.findAll().map((s) => s.user)).toEqual(['bob']);
  });

  test('a session expires once its ttl has passed', () => {
    const sessions = new SessionsService();
    const { expiresAt } = sessions.create({ user: 'ada', ttlSeconds: 60 });

    expect(sessions.purgeExpired(new Date(Date.parse(expiresAt) - 1))).toBe(0);
    expect(sessions.purgeExpired(new Date(expiresAt))).toBe(1);
  });
});
