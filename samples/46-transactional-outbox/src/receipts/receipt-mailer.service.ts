import { Injectable } from 'bunavel';
import type { GatewayStatus, SentReceipt } from './interfaces/receipt.interface';

/** The provider refused the address: sending again will not help. */
export class AddressRejectedError extends Error {
  override name = 'AddressRejectedError';
}

/**
 * Stands in for an email provider's API. It can be switched off to simulate an outage, refuses
 * addresses at `invalid.test`, and, like real providers, sends a repeated idempotency key once.
 */
@Injectable()
export class ReceiptMailer {
  status: GatewayStatus = 'up';
  private readonly sent = new Map<string, SentReceipt>();

  async send(receipt: SentReceipt): Promise<void> {
    if (this.status === 'down') throw new Error('mail gateway unavailable (503)');

    if (receipt.email.endsWith('@invalid.test'))
      throw new AddressRejectedError(`${receipt.email} was rejected`);

    if (!this.sent.has(receipt.id)) this.sent.set(receipt.id, receipt);
  }

  list(): SentReceipt[] {
    return [...this.sent.values()];
  }
}
