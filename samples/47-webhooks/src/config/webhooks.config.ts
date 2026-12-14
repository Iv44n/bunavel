import type { WebhooksModuleOptions } from 'bunavel/webhooks';

/** The types this shop sends; dispatch() and subscriptions refuse any other. */
export const SHOP_EVENT_TYPES = ['order.shipped', 'order.paid'] as const;

export type ShopEventType = (typeof SHOP_EVENT_TYPES)[number];

/** Read at boot, so tests can set the environment before compiling the app. */
export function webhooksOptions(): WebhooksModuleOptions {
  const dev = process.env.NODE_ENV !== 'production';

  return {
    eventTypes: [...SHOP_EVENT_TYPES],
    store: {}, // Bun.sql, on SqlModule's connection; tables are created at boot outside production
    // Seals endpoint secrets at rest. Generate one with `openssl rand -base64 32`.
    encryption: encryptionKeys(dev),
    retry: { attempts: 8, backoff: { delay: '5s', factor: 3, maxDelay: '1h' } },
    // In development, let partners subscribe http://localhost URLs (the SSRF policy blocks them).
    delivery: { allowHttp: dev, allowPrivateNetworks: dev, timeout: '10s' },
    receivers: {
      // The payment provider signs with the Standard Webhooks scheme and a whsec_ secret.
      payments: {
        scheme: 'standard',
        secret: paymentsSecret(dev),
      },
    },
  };
}

/** Optional in development; production must seal secrets, so WEBHOOK_KEYS is required there. */
function encryptionKeys(dev: boolean): { keys: string[] } | undefined {
  const keys = process.env.WEBHOOK_KEYS;

  if (keys) return { keys: keys.split(',') };

  if (!dev) throw new Error('WEBHOOK_KEYS must be set in production');

  return undefined;
}

/** A sample secret in development only; production must set PAYMENTS_WEBHOOK_SECRET. */
function paymentsSecret(dev: boolean): string {
  const secret = process.env.PAYMENTS_WEBHOOK_SECRET;

  if (secret) return secret;

  if (!dev) throw new Error('PAYMENTS_WEBHOOK_SECRET must be set in production');

  return 'whsec_c2FtcGxlLTQ3LXBheW1lbnRzLXNlY3JldA==';
}
