// Plays the payment provider in development: signs a payment webhook with the webhook secret
// and posts it to the running app.
//
//   bun scripts/simulate-payment.ts <paymentId> <amountCents> [succeeded|failed]
import { secretKey, standardHeaders } from 'bunavel/webhooks';
import { DEV_WEBHOOK_SECRET } from '../src/payments/payments.config';

const [paymentId, amount, outcome = 'succeeded'] = process.argv.slice(2);

if (!paymentId || !amount || !['succeeded', 'failed'].includes(outcome)) {
  console.error(
    'usage: bun scripts/simulate-payment.ts <paymentId> <amountCents> [succeeded|failed]',
  );
  process.exit(2);
}

// Empty counts as unset, as in the app.
const secret = process.env.PAYMENTS_WEBHOOK_SECRET || DEV_WEBHOOK_SECRET;
const url = new URL('/webhooks/payments', process.env.APP_URL ?? 'http://localhost:3000');
const body = JSON.stringify({
  type: `payment.${outcome}`,
  data: { paymentId, amount: Number(amount), currency: 'USD' },
});
// A new id per event: the app processes each id once.
const id = `msg_${Bun.randomUUIDv7().replaceAll('-', '')}`;
const timestamp = Math.floor(Date.now() / 1000);
const res = await fetch(url, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...standardHeaders([secretKey(secret)], id, timestamp, body),
  },
  body,
});

console.log(`${id} -> ${res.status} ${await res.text()}`);
