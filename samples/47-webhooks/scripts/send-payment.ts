/**
 * Plays the payment provider: posts a signed `payment.succeeded` webhook for an order.
 *
 *   bun scripts/send-payment.ts <orderId> [webhook-id]
 *
 * Send the same webhook-id twice to see the second copy skipped.
 */
import { secretKey, standardHeaders } from 'bunavel/webhooks';

const [orderId, id = `evt_${Bun.randomUUIDv7()}`] = process.argv.slice(2);

if (!orderId) throw new Error('usage: bun scripts/send-payment.ts <orderId> [webhook-id]');

const secret = process.env.PAYMENTS_WEBHOOK_SECRET ?? 'whsec_c2FtcGxlLTQ3LXBheW1lbnRzLXNlY3JldA==';
const url = process.env.SHOP_URL ?? 'http://localhost:3000';
const body = JSON.stringify({
  type: 'payment.succeeded',
  timestamp: new Date().toISOString(),
  data: { paymentId: `pay_${orderId.slice(-6)}`, orderId, amount: 4200 },
});
const headers = standardHeaders([secretKey(secret)], id, Math.floor(Date.now() / 1000), body);
const res = await fetch(`${url}/webhooks/payments`, {
  method: 'POST',
  headers: { ...headers, 'content-type': 'application/json' },
  body,
});

console.log(`webhook-id ${id}: ${res.status}`);
