// The connection error codes Bun 1.5 reports (errno names, e.g. EHOSTUNREACH, where 1.4 said
// ECONNREFUSED for most failures), as the mail retry, the Prisma adapter and the MQTT
// transport read them.
import { describe, expect, test } from 'bun:test';
import type { MailTransport } from '../packages/mail/src/interfaces/transport.interface';
import { once } from '../packages/mail/src/mailer/retry';
import { mapError } from '../packages/prisma/src/adapter/map-error';
import { isUnreachable } from '../packages/microservices/src/transports/mqtt/mqtt-package';

const failure = (code: string) => Object.assign(new Error(`connect ${code}`), { code });

describe('mail: whether a failed request reached the server', () => {
  const transport = { name: 't' } as MailTransport;
  const delivery = (code: string) =>
    once(
      transport,
      () => Promise.reject(failure(code)),
      { idempotencyKey: 'k', attempt: 1 },
      1000,
      {},
    ).then(
      () => 'sent',
      (e: { delivery?: string; retryable?: boolean }) =>
        `${e.delivery}${e.retryable ? ', retried' : ''}`,
    );

  test('not sent only for errors before a connection exists; every failure is retried', async () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])
      expect(await delivery(code)).toBe('not_sent, retried');

    // These can come after the request went out.
    for (const code of ['ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'ECONNRESET'])
      expect(await delivery(code)).toBe('unknown, retried');
  });
});

describe('prisma: Bun.sql connection errors', () => {
  test('an unreachable server, and a connection lost', () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT'])
      expect(mapError(failure(code))).toEqual({ kind: 'DatabaseNotReachable' });

    expect(mapError(failure('ECONNRESET'))).toEqual({ kind: 'ConnectionClosed' });
  });
});

describe('mqtt: a broker that is not reachable yet', () => {
  test('every connect failure Bun 1.5 names', () => {
    for (const code of [
      'ECONNREFUSED',
      'ENOTFOUND',
      'ENETUNREACH',
      'EHOSTUNREACH',
      'ETIMEDOUT',
      'ECONNRESET',
      'EPIPE',
    ])
      expect(isUnreachable({ code })).toBe(true);

    expect(isUnreachable({ code: 'EPROTO' })).toBe(false);
  });
});
