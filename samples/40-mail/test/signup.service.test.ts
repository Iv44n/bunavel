import { describe, expect, test } from 'bun:test';
import { MailModule, testTransport } from 'bunavel/mail';
import { Test } from 'bunavel/testing';
import { SignupService } from '../src/signup/signup.service';

describe('SignupService (unit)', () => {
  test('welcome() sends one message to the user, tagged and rendered', async () => {
    const outbox = testTransport();

    await using app = await Test.createTestingModule({
      imports: [MailModule.forRoot({ from: 'test@example.com', transport: outbox })],
      providers: [SignupService],
    }).compile();
    const result = await app.get(SignupService).welcome({ name: 'Ada', email: 'ada@example.com' });

    expect(result).toMatchObject({ id: 'test-1', transport: 'test', attempts: 1 });
    expect(outbox.sent).toHaveLength(1);
    expect(outbox.last?.tags).toEqual({ kind: 'welcome' });
    expect(outbox.last?.text).toContain('Thanks for signing up.');
  });
});
