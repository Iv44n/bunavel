import type { OutboxMessage } from '../interfaces/outbox-message.interface';
import type { OutboxPublisherFactory } from '../interfaces/outbox-publisher.interface';
import { loadMicroservices } from '../utils/peers';

export interface MicroservicePublisherOptions {
  /** A `ClientsModule` client, by name. */
  client: string;
  /**
   * `emit` (default): an event, published once the connection takes it (`@EventPattern`
   * handlers). `send`: a request; published once the handler replies, so its failure retries
   * the message (`@MessagePattern` handlers).
   */
  mode?: 'emit' | 'send';
  /** The pattern: a string or an object. Default: the topic. */
  pattern?: (message: OutboxMessage) => string | number | Record<string, unknown>;
  /** What the handler gets. Default: the payload. */
  data?: (message: OutboxMessage) => unknown;
}

/**
 * Publish to a microservice through a `@bunavel/microservices` client (loaded at boot, only
 * when used). Handlers see redeliveries after a crash or a failed attempt; make them
 * idempotent, or dedup with `OutboxInbox` keyed on the message id you put in `data`.
 */
export function microservicePublisher(
  options: MicroservicePublisherOptions,
): OutboxPublisherFactory {
  if (typeof options !== 'object' || options === null)
    throw new TypeError('microservicePublisher: options { client } are required');

  const { client, mode = 'emit', pattern, data } = options;

  if (typeof client !== 'string' || client === '')
    throw new TypeError('microservicePublisher: client must be a ClientsModule client name');

  if (mode !== 'emit' && mode !== 'send')
    throw new TypeError(
      `microservicePublisher: mode must be 'emit' or 'send', got ${String(mode)}`,
    );

  return {
    kind: 'microservice',
    async create(resolve) {
      const { ClientsModule } = await loadMicroservices();
      const proxy = resolve(ClientsModule.token(client));

      if (!proxy)
        throw new Error(
          `microservicePublisher: ClientsModule client "${client}" is not registered`,
        );

      return {
        async publish(message) {
          const p = pattern ? pattern(message) : message.topic;
          const d = data ? data(message) : message.payload;

          if (mode === 'send') await proxy.send(p, d);
          else await proxy.emit(p, d);
        },
      };
    },
  };
}
