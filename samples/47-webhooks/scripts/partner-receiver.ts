/**
 * A partner's server, for trying the sample by hand: prints every webhook it receives and, when
 * PARTNER_SECRET is set (the secret returned when the endpoint was created), checks its signature
 * in constant time and its timestamp against a 5 minute window. A bunavel app would use
 * `@VerifyWebhook` instead, which also skips webhook-ids it has already processed.
 *
 *   PARTNER_SECRET=whsec_... bun scripts/partner-receiver.ts
 */
import { timingSafeEqual } from 'node:crypto';
import { secretKey, signStandard } from 'bunavel/webhooks';

const port = Number(process.env.PARTNER_PORT ?? 4747);
const secret = process.env.PARTNER_SECRET;
const TOLERANCE_SECONDS = 5 * 60;

/** Whether one of the `v1,...` signatures sent matches ours, compared in constant time. */
function verify(headers: Headers, body: string, key: Uint8Array): boolean {
  const id = headers.get('webhook-id') ?? '';
  const timestamp = Number(headers.get('webhook-timestamp'));

  if (!id || !Number.isSafeInteger(timestamp)) return false;

  if (Math.abs(Date.now() / 1000 - timestamp) > TOLERANCE_SECONDS) return false;

  const expected = Buffer.from(signStandard([key], id, timestamp, body));
  const sent = (headers.get('webhook-signature') ?? '').split(' ').map((s) => Buffer.from(s));

  return sent.some((s) => s.length === expected.length && timingSafeEqual(s, expected));
}

Bun.serve({
  port,
  async fetch(req) {
    const body = await req.text();
    const signed = secret ? verify(req.headers, body, secretKey(secret)) : 'not checked';
    const id = req.headers.get('webhook-id');

    console.log(`${req.method} ${new URL(req.url).pathname} id=${id} signed=${signed}\n${body}`);

    // Refuse what doesn't verify, so the shop's delivery log shows it.
    return new Response(null, { status: signed === false ? 401 : 204 });
  },
});

console.log(`Partner receiver on http://localhost:${port}/hooks`);
