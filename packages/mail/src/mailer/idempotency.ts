import { MailValidationError } from '../errors/mail-validation.error';

// Visible ASCII, no spaces: Resend allows 256 characters, and batches append `:<from>-<to>`.
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,200}$/;

export function idempotencyKeyOf(options: { idempotencyKey?: string }): string {
  const key = options.idempotencyKey;

  if (key === undefined) return crypto.randomUUID();

  if (typeof key !== 'string' || !IDEMPOTENCY_KEY.test(key))
    throw new MailValidationError([
      `idempotencyKey: expected 1 to 200 visible ASCII characters (no spaces), got ${JSON.stringify(key)}`,
    ]);

  return key;
}
