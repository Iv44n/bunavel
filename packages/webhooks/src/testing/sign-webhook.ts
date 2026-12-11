import { hmac, utf8 } from '../utils/bytes';
import { secretKey } from '../signing/secrets';
import { signStandard } from '../signing/standard';

export interface SignWebhookOptions {
  scheme: 'standard' | 'stripe' | 'github';
  secret: string;
  /** An object (serialized with JSON.stringify) or the exact body string. */
  payload: unknown;
  /** standard: the `webhook-id`. Default `msg_<uuidv7>`. */
  id?: string;
  /** When it was signed. Default now. */
  timestamp?: Date | number;
  /** stripe/github: the header name. */
  header?: string;
}

/** A body and the headers that sign it, ready to post to a `@VerifyWebhook()` route. */
export interface SignedWebhook {
  readonly body: string;
  readonly headers: Record<string, string>;
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/**
 * Sign a webhook the way a sender would, for tests:
 *
 *   const { headers, body } = signWebhook({ scheme: 'standard', secret, payload: { type, data } });
 *   await fetch(url, { method: 'POST', headers, body });
 */
export function signWebhook(options: SignWebhookOptions): SignedWebhook {
  const body =
    typeof options.payload === 'string' ? options.payload : JSON.stringify(options.payload);
  const at = options.timestamp ?? Date.now();
  const seconds = Math.floor((at instanceof Date ? at.getTime() : at) / 1000);
  const json = { 'content-type': 'application/json' };

  switch (options.scheme) {
    case 'standard': {
      const id = options.id ?? `msg_${Bun.randomUUIDv7().replaceAll('-', '')}`;

      return {
        body,
        headers: {
          ...json,
          'webhook-id': id,
          'webhook-timestamp': String(seconds),
          'webhook-signature': signStandard([secretKey(options.secret)], id, seconds, body),
        },
      };
    }

    case 'stripe': {
      const sig = hex(hmac('sha256', utf8(options.secret), `${seconds}.`, body));

      return {
        body,
        headers: { ...json, [options.header ?? 'stripe-signature']: `t=${seconds},v1=${sig}` },
      };
    }

    case 'github': {
      const sig = hex(hmac('sha256', utf8(options.secret), body));

      return {
        body,
        headers: {
          ...json,
          [options.header ?? 'x-hub-signature-256']: `sha256=${sig}`,
          'x-github-delivery': options.id ?? Bun.randomUUIDv7(),
        },
      };
    }

    default:
      throw new TypeError(
        `signWebhook: unknown scheme ${String((options as { scheme: unknown }).scheme)}`,
      );
  }
}
