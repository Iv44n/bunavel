import { Module, type DynamicModule, type Provider, type Token } from '@bunavel/core';
import { WebhooksEvents } from './events/webhooks-events';
import { WebhookVerifier } from './incoming/webhook-verifier.service';
import type {
  WebhooksModuleAsyncOptions,
  WebhooksModuleOptions,
} from './interfaces/module-options.interface';
import type { ResolvedWebhooksOptions } from './interfaces/resolved-options.interface';
import { fanoutFor } from './outgoing/fanout.handler';
import { WebhookDeliveries } from './outgoing/webhook-deliveries.service';
import { WebhookEndpoints } from './outgoing/webhook-endpoints.service';
import { WebhookSecrets } from './outgoing/webhook-secrets';
import { WebhookWorker } from './outgoing/webhook-worker';
import { Webhooks } from './outgoing/webhooks.service';
import { WebhooksStorage } from './stores/webhooks-storage';
import { WebhooksConfigError } from './errors';
import { resolveOptions } from './utils/resolve-options';
import { DEFAULT_TOPIC, WEBHOOKS_OPTIONS } from './webhooks.constants';

/** What every app gets (`inject()` them anywhere: the module is global). */
export const WEBHOOKS_EXPORTS = [
  Webhooks,
  WebhookEndpoints,
  WebhookDeliveries,
  WebhookWorker,
  WebhookVerifier,
  WebhooksEvents,
  WebhooksStorage,
  WEBHOOKS_OPTIONS,
] as const;

/**
 * Signed webhooks, outgoing and incoming:
 *
 *   WebhooksModule.forRoot({
 *     eventTypes: ['order.shipped'],
 *     store: {},                      // Bun.sql: the outbox's client by default
 *     receivers: { payments: { scheme: 'standard', secret: env.PAYMENTS_SECRET } },
 *   }),
 *
 * Outgoing webhooks travel through the outbox, so OutboxModule must be registered too
 * (unless `outgoing: false`).
 */
@Module({})
export class WebhooksModule {
  static forRoot(options: WebhooksModuleOptions = {}): DynamicModule {
    const resolved = resolveOptions(options);

    return WebhooksModule.build({ useFactory: () => resolved }, resolved.topic, resolved.outgoing);
  }

  /**
   * Options from a factory. `outbox.topic` and `outgoing` decide which providers exist, so
   * they're given here, beside the factory (the factory may repeat them, unchanged).
   */
  static forRootAsync(
    options: WebhooksModuleAsyncOptions & { outbox?: { topic?: string }; outgoing?: boolean },
  ): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => WebhooksModuleOptions | Promise<WebhooksModuleOptions>;
    const topic = options.outbox?.topic ?? DEFAULT_TOPIC;
    const outgoing = options.outgoing ?? true;

    return {
      ...WebhooksModule.build(
        {
          inject: options.inject,
          useFactory: async (...deps: unknown[]) => {
            const given = await factory(...deps);
            const resolved = resolveOptions({
              outgoing,
              ...given,
              outbox: { topic, ...given?.outbox },
            });

            if (resolved.topic !== topic || resolved.outgoing !== outgoing)
              throw new WebhooksConfigError(
                'WebhooksModule.forRootAsync: pass outbox.topic and outgoing beside useFactory, not only from it',
              );

            return resolved;
          },
        },
        topic,
        outgoing,
      ),
      imports: options.imports,
    };
  }

  private static build(
    factory: {
      useFactory: (...deps: never[]) => ResolvedWebhooksOptions | Promise<ResolvedWebhooksOptions>;
      inject?: Token[];
    },
    topic: string,
    outgoing: boolean,
  ): DynamicModule {
    const providers: Provider[] = [
      { provide: WEBHOOKS_OPTIONS, ...factory },
      WebhooksEvents,
      WebhooksStorage,
      WebhookSecrets,
      WebhookWorker,
      Webhooks,
      WebhookEndpoints,
      WebhookDeliveries,
      WebhookVerifier,
    ];

    if (outgoing) providers.push(fanoutFor(topic));

    return { module: WebhooksModule, global: true, providers, exports: [...WEBHOOKS_EXPORTS] };
  }
}
