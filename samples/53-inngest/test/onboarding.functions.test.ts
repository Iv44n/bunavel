import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Inngest } from 'bunavel/inngest';
import { testInngestFunction } from 'bunavel/inngest/testing';
import { Test, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { MailerService } from '../src/mail/mailer.service';
import { userActivated, userSignedUp } from '../src/onboarding/onboarding.events';
import { UsersService } from '../src/users/users.service';

// The functions run in-process on @inngest/test: no Inngest, no dev server, real providers.
let app: TestingModule;
let mailer: MailerService;
let users: UsersService;

beforeEach(async () => {
  // A mailer the test holds on to: the functions get it wherever they inject MailerService.
  mailer = new MailerService();
  app = await Test.createTestingModule(AppModule)
    .overrideProvider(MailerService)
    .useValue(mailer)
    .compile();
  users = app.get(UsersService);
  // Sign-ups send an event; nothing should leave the test.
  spyOn(app.get(Inngest), 'send').mockResolvedValue({ ids: [] });
});

afterEach(() => app.close());

test('an activated user gets the welcome mail, then the tips', async () => {
  const ada = await users.signUp('ada@example.com');

  const run = await testInngestFunction(app, 'onboard-user', {
    events: [userSignedUp.create({ userId: ada.id, email: ada.email })],
    // waitForEvent would suspend on Inngest: the mock is the event that resumed it.
    steps: { 'wait-for-activation': () => userActivated.create({ userId: ada.id }) },
  });

  expect(run.error).toBeUndefined();
  expect(run.result).toEqual({ userId: 'u_1', activated: true });
  expect(run.calls.map((c) => [c.tool, c.id])).toEqual([
    ['run', 'load-user'],
    ['run', 'send-welcome'],
    ['waitForEvent', 'wait-for-activation'],
    ['run', 'send-tips'],
  ]);
  expect(mailer.sent.map((m) => m.template)).toEqual(['welcome', 'tips']);
});

test('a user who never activates gets a nudge when the wait times out', async () => {
  const bo = await users.signUp('bo@example.com');

  const run = await testInngestFunction(app, 'onboard-user', {
    events: [userSignedUp.create({ userId: bo.id, email: bo.email })],
    steps: { 'wait-for-activation': () => null }, // null: the 3-day timeout passed
  });

  expect(run.result).toEqual({ userId: 'u_1', activated: false });
  expect(mailer.sent).toEqual([
    { to: 'bo@example.com', template: 'welcome' },
    { to: 'bo@example.com', template: 'nudge' },
  ]);
});

test('an unknown user fails the run without retries', async () => {
  const run = await testInngestFunction(app, 'onboard-user', {
    events: [userSignedUp.create({ userId: 'u_404', email: 'gone@example.com' })],
  });

  expect(run.result).toBeUndefined();
  expect(run.error).toMatchObject({ name: 'NonRetriableError', message: 'user u_404 is gone' });
  expect(mailer.sent).toEqual([]);
});

test('the weekly cron nudges only inactive users, one step per mail', async () => {
  await users.signUp('ada@example.com');
  await users.signUp('bo@example.com');
  await users.signUp('cy@example.com');
  await users.activate('u_2');

  const run = await testInngestFunction(app, 'weekly-reminders');

  expect(run.result).toEqual({ reminded: 2 });
  expect(run.calls.map((c) => c.id)).toEqual(['find-inactive', 'remind', 'remind:1']);
  expect(mailer.sent.map((m) => m.to)).toEqual(['ada@example.com', 'cy@example.com']);
});
