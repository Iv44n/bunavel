import { inject } from 'bunavel';
import {
  OnWorkerEvent,
  Process,
  Processor,
  UnrecoverableError,
  type Job,
  type JobOf,
} from 'bunavel/queue';
import { EmailsQueue } from './emails.queue';
import { MailerService, PermanentDeliveryError } from './mailer.service';

/** Runs the jobs of the `emails` queue, two at a time. */
@Processor(EmailsQueue, { concurrency: 2 })
export class EmailsConsumer {
  private readonly mailer = inject(MailerService);

  @Process('welcome')
  welcome(job: JobOf<typeof EmailsQueue, 'welcome'>) {
    return this.deliver(job.data.to, `Welcome, ${job.data.name}!`);
  }

  @Process('receipt')
  receipt(job: JobOf<typeof EmailsQueue, 'receipt'>) {
    // currency was defaulted by the schema before this ran.
    const { orderId, amount, currency } = job.data;

    return this.deliver(job.data.to, `Receipt for ${orderId}: ${amount.toFixed(2)} ${currency}`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error) {
    console.warn(
      `emails job ${job?.id} (${job?.name}), try ${job?.attemptsMade}: ${error.message}`,
    );
  }

  private async deliver(to: string, subject: string) {
    try {
      const { messageId } = await this.mailer.send(to, subject);

      // The return value becomes the job's result.
      return { messageId };
    } catch (error) {
      // A thrown error is retried (up to `attempts`); an UnrecoverableError fails the job at once.
      if (error instanceof PermanentDeliveryError) throw new UnrecoverableError(error.message);

      throw error;
    }
  }
}
