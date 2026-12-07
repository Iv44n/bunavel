import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadMicroservices } from '../utils/peers';

export interface MicroserviceCheckOptions extends IndicatorOptions {
  /**
   * A client registered with `ClientsModule` (its name): checks that it can connect. Leave it
   * out and pass `transport` / `options` to dial the service with a client of its own instead.
   */
  client?: string;
  /** Client options, as `createClient()` takes them: `{ transport, options }`. */
  transport?: string;
  options?: object;
}

/**
 * Connects to a microservice (Nest's `MicroserviceHealthIndicator.pingCheck`): through a
 * `ClientsModule` client, or with a client of its own that is closed after each check.
 * Default name: `microservice`, or `microservice:<client>`.
 */
export function microserviceCheck(options: MicroserviceCheckOptions): HealthIndicator {
  const { client: clientName, transport } = options;
  if (clientName === undefined && transport === undefined)
    throw new Error('microserviceCheck(): pass `client` (a ClientsModule name) or `transport`');
  const name = clientName ? `microservice:${clientName}` : 'microservice';
  return defineIndicator('microserviceCheck()', name, options, async (ctx) => {
    const { ClientsModule, createClient } = await loadMicroservices();
    if (clientName !== undefined) {
      const client = required(
        ctx.resolve(ClientsModule.token(clientName)),
        `ClientsModule client "${clientName}"`,
      );
      await client.connect();
      return;
    }
    const client = createClient({ transport, options: options.options });
    // A connect still pending at the timeout is closed, so it doesn't leak.
    const onAbort = () => void client.close().catch(() => {});
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    try {
      await client.connect();
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      await client.close().catch(() => {});
    }
  });
}
