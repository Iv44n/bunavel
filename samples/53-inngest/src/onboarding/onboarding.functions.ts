import { inject } from 'bunavel';
import { InngestFunction, NonRetriableError, cron, type InngestContext } from 'bunavel/inngest';
import { MailerService } from '../mail/mailer.service';
import { UsersService } from '../users/users.service';
import { userActivated, userSignedUp } from './onboarding.events';

const weekly = cron('0 9 * * 1');

/**
 * Inngest functions are methods of an ordinary provider: `this` is the instance, so injected
 * services work. Inngest runs the handler once per step and memoizes each `step.run()` result, so
 * a retried or resumed run never sends the welcome mail twice.
 */
export class OnboardingFunctions {
  private readonly mailer = inject(MailerService);
  private readonly users = inject(UsersService);

  @InngestFunction({ id: 'onboard-user', triggers: [userSignedUp], retries: 3 })
  async onboard({ event, step }: InngestContext<[typeof userSignedUp]>) {
    const { userId, email } = event.data;

    await step.run('load-user', () => {
      // A user deleted before the run started: retrying won't bring it back.
      if (!this.users.findOne(userId)) throw new NonRetriableError(`user ${userId} is gone`);
    });
    await step.run('send-welcome', () => this.mailer.send(email, 'welcome'));

    // The run suspends on Inngest (no memory, no worker) until the user activates or 3 days pass.
    const activation = await step.waitForEvent('wait-for-activation', {
      event: userActivated,
      timeout: '3d',
      match: 'data.userId',
    });

    if (!activation) {
      await step.run('send-nudge', () => this.mailer.send(email, 'nudge'));

      return { userId, activated: false };
    }

    await step.run('send-tips', () => this.mailer.send(email, 'tips'));

    return { userId, activated: true };
  }

  /** A cron trigger: every Monday at 09:00, nudge whoever hasn't activated yet. */
  @InngestFunction({ id: 'weekly-reminders', triggers: [weekly] })
  async remind({ step }: InngestContext<[typeof weekly]>) {
    const emails = await step.run('find-inactive', () =>
      this.users.inactive().map((user) => user.email),
    );

    // One step per mail: a failure retries only the mails not sent yet.
    for (const email of emails) await step.run('remind', () => this.mailer.send(email, 'nudge'));

    return { reminded: emails.length };
  }
}
