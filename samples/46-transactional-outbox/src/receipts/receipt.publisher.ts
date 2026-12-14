import { NonRetryableMessageError, type OutboxPublishFunction } from 'bunavel/outbox';
import type { ReceiptRequested } from '../orders/interfaces/order.interface';
import { AddressRejectedError, type ReceiptMailer } from './receipt-mailer.service';

/**
 * The outbox publisher for `receipt.requested`. Resolving marks the message published; throwing
 * retries it, and `NonRetryableMessageError` dead-letters it at once.
 */
export function receiptPublisher(mailer: ReceiptMailer): OutboxPublishFunction {
  return async (message) => {
    const { orderId, email } = message.payload as ReceiptRequested;

    try {
      await mailer.send({ id: message.id, orderId, email });
    } catch (error) {
      if (error instanceof AddressRejectedError) throw new NonRetryableMessageError(error.message);

      throw error;
    }
  };
}
