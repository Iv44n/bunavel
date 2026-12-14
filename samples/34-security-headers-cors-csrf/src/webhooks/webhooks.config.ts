import { InjectionToken } from 'bunavel';

/** The secret the payment provider signs its webhooks with. */
export const WEBHOOK_SECRET = new InjectionToken<string>('WEBHOOK_SECRET');

export function webhookSecret(): string {
  const secret = process.env.WEBHOOK_SECRET;

  if (secret) return secret;

  if (process.env.NODE_ENV === 'production')
    throw new Error('WEBHOOK_SECRET must be set in production');

  return 'dev-only-webhook-secret';
}
