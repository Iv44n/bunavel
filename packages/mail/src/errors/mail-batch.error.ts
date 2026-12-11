import type { SendResult } from '../interfaces/send-result.interface';
import { MailError } from './mail.error';

/** `sendBatch()` sent some messages but not all. `results` is in input order. */
export class MailBatchError extends MailError {
  override name = 'MailBatchError';
  constructor(readonly results: ReadonlyArray<SendResult | MailError>) {
    const failed = results.filter((r) => r instanceof MailError);

    super(
      `${failed.length} of ${results.length} messages not sent: ${(failed[0] as MailError).message}`,
      { cause: failed[0] },
    );
  }

  /** The messages that failed, with their index in the batch. */
  get failed(): Array<{ index: number; error: MailError }> {
    const out: Array<{ index: number; error: MailError }> = [];

    this.results.forEach((r, index) => {
      if (r instanceof MailError) out.push({ index, error: r });
    });

    return out;
  }
}
