import { Injectable, NotFoundException, inject } from 'bunavel';
import { queueToken } from 'bunavel/queue';
import type { SendReceipt, SendWelcome } from './dto/email.dto';
import { EmailsQueue } from './emails.queue';

/** The producer side: adds jobs and reads them back. */
@Injectable()
export class EmailsService {
  // A TypedQueue: add() accepts only 'welcome' and 'receipt', each with its own data.
  private readonly queue = inject(queueToken(EmailsQueue));

  async sendWelcome(input: SendWelcome) {
    const job = await this.queue.add('welcome', input);

    return { jobId: job.id };
  }

  async sendReceipt(input: SendReceipt) {
    // One receipt per order: the job id deduplicates repeated requests.
    const job = await this.queue.add('receipt', input, { jobId: `receipt-${input.orderId}` });

    return { jobId: job.id };
  }

  async status(id: string) {
    // State first: a job read after it says 'failed' carries its failure too.
    const state = await this.queue.getJobState(id);
    const job = await this.queue.getJob(id);

    if (state === 'unknown' || !job) throw new NotFoundException(`Job ${id} not found`);

    return {
      id: job.id,
      name: job.name,
      state,
      attemptsMade: job.attemptsMade,
      result: job.returnvalue ?? null,
      failedReason: job.failedReason ?? null,
    };
  }
}
