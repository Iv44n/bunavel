import { expect, test } from 'bun:test';
import { NonRetryableMessageError, type OutboxMessage } from 'bunavel/outbox';
import { ReceiptMailer } from '../src/receipts/receipt-mailer.service';
import { receiptPublisher } from '../src/receipts/receipt.publisher';

// The publisher on its own, no database: what it does with each provider answer.
function message(email: string, id = 'msg-1'): OutboxMessage {
  return {
    id,
    topic: 'receipt.requested',
    key: undefined,
    payload: { orderId: 'order-1', email },
    headers: {},
    createdAt: new Date(),
    attempt: 1,
  };
}

const context = { signal: new AbortController().signal };

test('sends a receipt once per message id', async () => {
  const mailer = new ReceiptMailer();
  const publish = receiptPublisher(mailer);

  await publish(message('ada@example.com'), context);
  await publish(message('ada@example.com'), context); // a redelivery

  expect(mailer.list()).toEqual([{ id: 'msg-1', orderId: 'order-1', email: 'ada@example.com' }]);
});

test('an outage throws a plain error, so the outbox retries', async () => {
  const mailer = new ReceiptMailer();

  mailer.status = 'down';

  const sending = Promise.resolve(receiptPublisher(mailer)(message('ada@example.com'), context));

  await expect(sending).rejects.toThrow('mail gateway unavailable');
  await expect(sending).rejects.not.toBeInstanceOf(NonRetryableMessageError);
});

test('a rejected address throws NonRetryableMessageError, so it is dead-lettered', async () => {
  const sending = Promise.resolve(
    receiptPublisher(new ReceiptMailer())(message('x@invalid.test'), context),
  );

  await expect(sending).rejects.toBeInstanceOf(NonRetryableMessageError);
});
