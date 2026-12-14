import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { MailModule, MailTransportError, testTransport } from 'bunavel/mail';
import { UnrecoverableError } from 'bunavel/queue';
import { Test, type TestingModule } from 'bunavel/testing';
import { APP_URL, UNSUBSCRIBE_SECRET } from '../src/app.constants';
import { DatabaseModule } from '../src/database/database.module';
import { DigestService } from '../src/digest/digest.service';
import { UnsubscribeLinks } from '../src/users/unsubscribe-links';
import { UsersRepository } from '../src/users/users.repository';
import { SECRET } from './helpers';

// No Redis needed: DigestService is called directly, with SQLite in memory and the test outbox.
describe('DigestService', () => {
  const outbox = testTransport();
  let app: TestingModule;
  let users: UsersRepository;
  let digest: DigestService;

  const at = (iso: string) => new Date(iso);

  beforeEach(async () => {
    outbox.clear();
    app = await Test.createTestingModule({
      imports: [
        MailModule.forRoot({ from: 'Acme <hello@acme.test>', transport: outbox, retries: 0 }),
        DatabaseModule.forRoot(':memory:'),
      ],
      providers: [
        { provide: APP_URL, useValue: 'http://acme.test' },
        { provide: UNSUBSCRIBE_SECRET, useValue: SECRET },
        UsersRepository,
        UnsubscribeLinks,
        DigestService,
      ],
    }).compile();
    users = app.get(UsersRepository);
    digest = app.get(DigestService);
    users.create({ name: 'Ada', email: 'ada@acme.test' }, at('2026-01-14T09:00:00Z'));
    users.create({ name: 'Grace', email: 'grace@acme.test' }, at('2026-01-15T10:00:00Z'));
    users.create({ name: 'Lin', email: 'lin@acme.test' }, at('2026-01-15T23:59:59Z'));
    users.create({ name: 'Later', email: 'later@acme.test' }, at('2026-01-16T00:00:00Z'));
  });

  afterEach(() => app.close());

  const day15 = () => digest.summary('2026-01-15')!;

  test('summary() counts the day in UTC, from midnight to midnight', () => {
    expect(digest.summary('2026-01-15')).toEqual({
      day: '2026-01-15',
      newcomers: ['Grace', 'Lin'],
      joined: 2,
      members: 3,
    });
    expect(digest.summary('2026-01-10')).toBeNull();
  });

  test('subscribers are read in pages by id, without the unsubscribed', () => {
    users.unsubscribe(2);
    const until = '2026-01-16T00:00:00.000Z';

    expect(users.subscriberIds(until, 0, 1)).toEqual([1]);
    expect(users.subscriberIds(until, 1, 1)).toEqual([3]);
    expect(users.subscriberIds(until, 3, 1)).toEqual([]);
  });

  test('sendTo() sends the digest with a working unsubscribe link', async () => {
    expect(await digest.sendTo(1, day15())).toEqual({ sent: 'test-1' });

    const mail = outbox.last!;

    expect(mail.to).toEqual([{ name: 'Ada', address: 'ada@acme.test' }]);
    expect(mail.subject).toBe('Your Acme digest for 2026-01-15');
    expect(mail.text).toContain('New members: Grace, Lin.');
    expect(mail.text).toContain('Acme now has 3 members.');
    expect(mail.idempotencyKey).toBe('digest-2026-01-15-1');

    const link = mail.headers['List-Unsubscribe']!.slice(1, -1);
    const token = new URL(link).searchParams.get('token')!;

    expect(link).toStartWith('http://acme.test/unsubscribe?token=1.');
    expect(app.get(UnsubscribeLinks).verify(token)).toBe(1);
  });

  test('an unsubscribed user gets nothing', async () => {
    users.unsubscribe(2);

    expect(await digest.sendTo(2, day15())).toEqual({ skipped: 'unsubscribed' });
    expect(outbox.sent).toHaveLength(0);
  });

  test('a permanent failure is not retried by the queue', async () => {
    outbox.failNext(new MailTransportError('test', 'bad address', { status: 422 }));

    await expect(digest.sendTo(1, day15())).rejects.toBeInstanceOf(UnrecoverableError);
  });

  test('a temporary failure is thrown as is, so the queue retries the job', async () => {
    outbox.failNext(new MailTransportError('test', 'busy', { status: 503, retryable: true }));

    const error = await digest.sendTo(1, day15()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
  });
});
