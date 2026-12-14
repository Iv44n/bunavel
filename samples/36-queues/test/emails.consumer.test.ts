import { describe, expect, test } from 'bun:test';
import { UnrecoverableError, type JobOf } from 'bunavel/queue';
import { Test } from 'bunavel/testing';
import { EmailsConsumer } from '../src/emails/emails.consumer';
import { EmailsQueue } from '../src/emails/emails.queue';
import { MailerService } from '../src/emails/mailer.service';

// No Redis needed: the consumer is a plain provider, so its handlers can be called directly.
type WelcomeJob = JobOf<typeof EmailsQueue, 'welcome'>;

const welcomeJob = (to: string) => ({ data: { to, name: 'Ada' } }) as WelcomeJob;

describe('EmailsConsumer (unit)', () => {
  test('a handler sends the email and returns the message id as the job result', async () => {
    await using app = await Test.createTestingModule({
      providers: [MailerService, EmailsConsumer],
    }).compile();
    const consumer = app.get(EmailsConsumer);

    expect(await consumer.welcome(welcomeJob('ada@example.com'))).toEqual({ messageId: 'msg-1' });
    expect(app.get(MailerService).sent).toEqual([
      { messageId: 'msg-1', to: 'ada@example.com', subject: 'Welcome, Ada!', attempt: 1 },
    ]);
  });

  test('a transient error is rethrown as is, so the job is retried', async () => {
    await using app = await Test.createTestingModule({
      providers: [MailerService, EmailsConsumer],
    }).compile();
    const consumer = app.get(EmailsConsumer);
    const job = welcomeJob('flaky@example.com');

    await expect(consumer.welcome(job)).rejects.toThrow('421 try again later');
    await expect(consumer.welcome(job)).rejects.toThrow('421 try again later');
    expect(await consumer.welcome(job)).toEqual({ messageId: 'msg-1' });
  });

  test('a permanent error becomes an UnrecoverableError, which is not retried', async () => {
    await using app = await Test.createTestingModule({
      providers: [MailerService, EmailsConsumer],
    }).compile();

    await expect(app.get(EmailsConsumer).welcome(welcomeJob('nobody@bounce.test'))).rejects.toThrow(
      UnrecoverableError,
    );
  });
});

describe('EmailsQueue schemas', () => {
  test('a receipt defaults its currency; bad data is rejected', () => {
    const receipt = EmailsQueue.jobs.receipt;

    expect(receipt.parse({ to: 'a@b.co', orderId: 'o1', amount: 5 })).toEqual({
      to: 'a@b.co',
      orderId: 'o1',
      amount: 5,
      currency: 'USD',
    });
    expect(receipt.safeParse({ to: 'nope', orderId: 'o1', amount: -1 }).success).toBe(false);
    expect(receipt.safeParse({ to: 'a@b.co', orderId: 'a:b', amount: 5 }).success).toBe(false);
  });
});
