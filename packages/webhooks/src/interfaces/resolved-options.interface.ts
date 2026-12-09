import type { SqlWebhookStoreOptions, WebhookRetryOptions } from './module-options.interface';
import type { WebhookEvent } from './events.interface';
import type { WebhooksLogger } from './logger.interface';
import type { WebhookStore } from './store.interface';
import type { WebhookTransport } from './transport.interface';
import type { ResolvedReceiver } from '../incoming/resolve-receivers';

/** @internal The options after validation and defaults. */
export interface ResolvedWebhooksOptions {
  readonly eventTypes: ReadonlySet<string>;
  readonly store:
    | { kind: 'memory' }
    | { kind: 'sql'; options: SqlWebhookStoreOptions }
    | { kind: 'custom'; store: WebhookStore };
  readonly topic: string;
  readonly outgoing: boolean;
  readonly retry: {
    readonly attempts: number;
    readonly delay: number;
    readonly factor: number;
    readonly maxDelay: number;
    readonly retryIf: WebhookRetryOptions['retryIf'];
  };
  readonly disableEndpointAfter: number | undefined;
  readonly secretRotationOverlap: number;
  readonly encryptionKeys: readonly string[];
  readonly delivery: {
    readonly timeout: number;
    readonly allowHttp: boolean;
    readonly allowPrivateNetworks: boolean;
    readonly allowedAddresses: readonly string[];
    readonly maxResponseSize: number;
    readonly userAgent: string;
    readonly maxPayloadSize: number;
  };
  readonly worker: {
    readonly enabled: boolean;
    readonly pollInterval: number;
    readonly batchSize: number;
    readonly concurrency: number;
    readonly lease: number;
    readonly shutdownTimeout: number;
  };
  readonly transport: WebhookTransport | undefined;
  readonly receivers: ReadonlyMap<string, ResolvedReceiver>;
  readonly onEvent: ((event: WebhookEvent) => void) | undefined;
  readonly logger: WebhooksLogger;
}
