import { WebhooksConfigError } from '../errors';
import type {
  IncomingWebhookRequest,
  WebhookReceiverOptions,
} from '../interfaces/receiver.interface';
import {
  GithubWebhookScheme,
  StandardWebhookScheme,
  StripeWebhookScheme,
} from '../signing/builtin-schemes';
import { WebhookSignatureScheme } from '../signing/scheme';
import { toMs } from '../utils/to-ms';

/** @internal A receiver after validation: its scheme instance and HMAC keys. */
export interface ResolvedReceiver {
  readonly name: string;
  readonly scheme: WebhookSignatureScheme;
  readonly keys: readonly Uint8Array[];
  readonly tolerance: number;
  readonly header: string | undefined;
  readonly id:
    ((payload: unknown, request: IncomingWebhookRequest) => string | undefined) | undefined;
  readonly dedupe: boolean;
  readonly consumer: string;
  readonly maxBodySize: number;
  readonly claimTimeout: number;
  readonly maxProcessing: number;
}

const BUILT_IN = {
  standard: () => new StandardWebhookScheme(),
  stripe: () => new StripeWebhookScheme(),
  github: () => new GithubWebhookScheme(),
} as const;

export function resolveReceivers(
  receivers: Record<string, WebhookReceiverOptions> | undefined,
): Map<string, ResolvedReceiver> {
  const out = new Map<string, ResolvedReceiver>();

  for (const [name, r] of Object.entries(receivers ?? {})) {
    const where = `WebhooksModule receivers.${name}`;

    if (typeof r !== 'object' || r === null)
      throw new WebhooksConfigError(`${where} must be an object`);

    const scheme =
      typeof r.scheme === 'string'
        ? BUILT_IN[r.scheme]?.()
        : r.scheme instanceof WebhookSignatureScheme
          ? r.scheme
          : undefined;

    if (!scheme)
      throw new WebhooksConfigError(
        `${where}.scheme must be 'standard', 'stripe', 'github' or a WebhookSignatureScheme instance`,
      );

    const secrets = typeof r.secret === 'string' ? [r.secret] : r.secret;

    if (
      !Array.isArray(secrets) ||
      secrets.length === 0 ||
      !secrets.every((s) => typeof s === 'string' && s !== '')
    )
      throw new WebhooksConfigError(`${where}.secret must be a non-empty string or array of them`);

    let keys: Uint8Array[];

    try {
      keys = secrets.map((s) => scheme.key(s));
    } catch (error) {
      throw new WebhooksConfigError(`${where}.secret: ${(error as Error).message}`, {
        cause: error,
      });
    }

    if (r.id !== undefined && typeof r.id !== 'function')
      throw new WebhooksConfigError(`${where}.id must be a function (payload, request) => id`);

    const consumer = r.consumer ?? `webhooks:${name}`;

    if (typeof consumer !== 'string' || consumer === '' || consumer.length > 185)
      throw new WebhooksConfigError(`${where}.consumer must be a string of 1 to 185 characters`);

    const maxBodySize = r.maxBodySize ?? 1024 * 1024;

    if (!Number.isSafeInteger(maxBodySize) || maxBodySize < 1)
      throw new WebhooksConfigError(`${where}.maxBodySize must be a positive integer`);

    out.set(name, {
      name,
      scheme,
      keys,
      tolerance: toMs(r.tolerance ?? '5m', `${where}.tolerance`),
      header: r.header?.toLowerCase(),
      id: r.id,
      dedupe: r.dedupe ?? true,
      consumer,
      maxBodySize,
      claimTimeout: toMs(r.claimTimeout ?? '5m', `${where}.claimTimeout`),
      maxProcessing: toMs(r.maxProcessing ?? '5m', `${where}.maxProcessing`),
    });
  }

  return out;
}
