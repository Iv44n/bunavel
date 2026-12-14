import { Injectable, inject } from 'bunavel';
import { Mailer, type MailMessage } from 'bunavel/mail';
import type { CreateOrder } from './dto/order.dto';
import type { Order, ReceiptStatus } from './interfaces/order.interface';
import { ORDERS_OPTIONS } from './orders.constants';

const euros = new Intl.NumberFormat('en', { style: 'currency', currency: 'EUR' });

@Injectable()
export class OrdersService {
  private readonly mailer = inject(Mailer);
  private readonly options = inject(ORDERS_OPTIONS);

  async create(input: CreateOrder): Promise<{ order: Order; receipt: ReceiptStatus }> {
    // A real app gets the id from its database; it also makes the receipt's idempotency key.
    const order = { id: crypto.randomUUID(), ...input };

    return { order, receipt: await this.sendReceipt(order) };
  }

  /**
   * The receipt as plain text with a small attachment. Its idempotency key is tied to the order,
   * so retries (the mailer's and the queue's) never deliver it twice.
   */
  private async sendReceipt(order: Order): Promise<ReceiptStatus> {
    const total = euros.format(order.total);
    const message: MailMessage = {
      to: order.email,
      subject: 'Your receipt from Cats Shelter',
      text: `Thanks for your order of ${order.item}. Total: ${total}.`,
      attachments: [
        {
          filename: 'receipt.txt',
          contentType: 'text/plain',
          content: `Order #${order.id}\n${order.item}\n${total}\n`,
        },
      ],
      tags: { kind: 'receipt' },
    };
    const idempotencyKey = `order-${order.id}-receipt`;

    if (this.options.queued) {
      // Validated and rendered now; a worker sends it, with BullMQ retries on top.
      const { jobId } = await this.mailer.queue(message, { idempotencyKey });

      return { queued: true, jobId, idempotencyKey };
    }

    const { id } = await this.mailer.send(message, { idempotencyKey });

    return { queued: false, id, idempotencyKey };
  }
}
