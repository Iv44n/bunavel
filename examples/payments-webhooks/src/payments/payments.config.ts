/**
 * Signs the fake provider's webhooks. It is public (it is in this file), so it is only used
 * when the fake provider is switched on, and never in production.
 */
export const DEV_WEBHOOK_SECRET = 'whsec_ZGV2LW9ubHktcGF5bWVudHMtd2ViaG9vay1zZWNyZXQ=';

export interface PaymentsConfig {
  /** The provider's webhook signing secret (`whsec_...`). */
  webhookSecret: string;
  /** The provider's API, or undefined to use the fake gateway. */
  api?: { url: string; key: string };
}

/** `whsec_` and at least 24 bytes of standard base64: a placeholder like `whsec_REPLACE_ME` fails. */
const SECRET = /^whsec_(?:[A-Za-z0-9+/]{4}){8,}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Reads the payments settings. The fake provider and its public secret need an explicit
 * opt-in: PAYMENTS_FAKE=1, or NODE_ENV=development or test (`bun test` sets test). Without
 * it, the real settings are required, and production never runs the fake.
 */
export function paymentsConfig(
  env: Record<string, string | undefined> = process.env,
): PaymentsConfig {
  const production = env.NODE_ENV === 'production';
  const fake =
    !production &&
    (env.PAYMENTS_FAKE === '1' || env.NODE_ENV === 'development' || env.NODE_ENV === 'test');
  // Empty values count as unset.
  const secret = env.PAYMENTS_WEBHOOK_SECRET || undefined;
  const url = env.PAYMENTS_API_URL || undefined;
  const key = env.PAYMENTS_API_KEY || undefined;

  if (production && env.PAYMENTS_FAKE === '1') {
    throw new Error('PAYMENTS_FAKE=1 is refused in production');
  }

  if (!fake && !(secret && url && key)) {
    throw new Error(
      'Set PAYMENTS_WEBHOOK_SECRET, PAYMENTS_API_URL and PAYMENTS_API_KEY, ' +
        'or PAYMENTS_FAKE=1 to use the fake provider outside production',
    );
  }

  const webhookSecret = secret ?? DEV_WEBHOOK_SECRET;

  if (!SECRET.test(webhookSecret)) {
    throw new Error('PAYMENTS_WEBHOOK_SECRET must be whsec_ followed by base64 (24+ bytes)');
  }

  if (!fake && webhookSecret === DEV_WEBHOOK_SECRET) {
    throw new Error('PAYMENTS_WEBHOOK_SECRET is the public development secret');
  }

  if (url && (!URL.canParse(url) || (production && new URL(url).protocol !== 'https:'))) {
    throw new Error('PAYMENTS_API_URL must be a URL, https:// in production');
  }

  return { webhookSecret, api: url && key ? { url, key } : undefined };
}
